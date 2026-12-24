/**
 * Installs an update onto the data volume: `<tools dir>/<tool>/<tag>/` with a
 * `tool.json`, named by the `current` link, which is swapped atomically.
 * Nothing is half-made in place: everything happens in a `.incoming-<uuid>/`
 * folder beside it, which is deleted whatever the outcome.
 */
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { assertInside, readTar, type Sink, zipEntries } from "./archive.ts";
import { checkCompanions } from "./companions.ts";
import { type FoundRelease, type GitHub, sumFor, UpdateProblem } from "./github.ts";
import { CURRENT, type ToolManifest } from "./paths.ts";
import type { ToolSpec } from "./specs.ts";
import { probeVersion } from "./version.ts";

/** The link that names the update used before the current one, kept until a later start. */
export const PREVIOUS = "previous";

/** Folders an update is made in, deleted at start if a stop left one behind. */
const INCOMING = ".incoming-";

/** The most an archive may unpack to before it is refused. */
const MAX_UNPACKED_BYTES = 2 * 1024 * 1024 * 1024;

/** What an install needs besides the release. */
export interface InstallOptions {
  readonly github: GitHub;
  /** The tools folder on the data volume. */
  readonly toolsDir: string;
  /** How long the new copy's version command may take. */
  readonly timeoutMs: number;
  /** The time written as `installedAt`. */
  readonly now: () => Date;
}

/** The folder of a program's updates. */
export const updatesFolder = (spec: ToolSpec, toolsDir: string): string =>
  join(toolsDir, spec.imageFolder);

/** Where a link points, or `null` when there is no link there. */
const linkTarget = (path: string): string | null => {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch {
    return null;
  }
};

/** Writes a folder's entries to disk, so a rename in it survives a power loss. */
const syncFolder = (folder: string): void => {
  const fd = openSync(folder, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

/** Points the link `name` in `folder` at `target` in one rename, through a temporary link. */
const relink = (folder: string, name: string, target: string): void => {
  const temporary = join(folder, `${name}.tmp-${crypto.randomUUID()}`);
  symlinkSync(target, temporary);
  renameSync(temporary, join(folder, name));
};

/**
 * Makes `target` (a folder beside `current`) the update in use: `previous`
 * names the one it replaces, then `current` moves in one rename, and the
 * folder is synced.
 */
export const swapCurrent = (folder: string, target: string): void => {
  const before = linkTarget(join(folder, CURRENT));
  if (before !== null && before !== target) relink(folder, PREVIOUS, before);
  relink(folder, CURRENT, target);
  syncFolder(folder);
};

/**
 * Stops using the update on the data volume, so the image's copy is used (or,
 * for Deno, none). Its folder stays, named by `previous`, as a running
 * download may still use it; a later start deletes what is older. Returns
 * whether there was one.
 */
export const removeCurrent = (spec: ToolSpec, toolsDir: string): boolean => {
  const folder = updatesFolder(spec, toolsDir);
  const before = linkTarget(join(folder, CURRENT));
  if (before === null) return false;
  relink(folder, PREVIOUS, before);
  unlinkSync(join(folder, CURRENT));
  syncFolder(folder);
  return true;
};

/**
 * Deletes what no download can be using, before any starts: unfinished
 * `.incoming-*` folders, leftover temporary links, and every update folder
 * but the ones `current` and `previous` name. Only folders directly inside
 * the program's folder are deleted, never through a link.
 */
export const pruneUpdates = (spec: ToolSpec, toolsDir: string): void => {
  const folder = updatesFolder(spec, toolsDir);
  let names: ReadonlyArray<string>;
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  const keep = new Set(
    [linkTarget(join(folder, CURRENT)), linkTarget(join(folder, PREVIOUS))].filter(
      (name): name is string => name !== null,
    ),
  );
  for (const name of names) {
    if (name === CURRENT || name === PREVIOUS || keep.has(name)) continue;
    const path = join(folder, name);
    const stale = name.startsWith(INCOMING) || /^(current|previous)\.tmp-/.test(name);
    let isFolder: boolean;
    try {
      isFolder = lstatSync(path).isDirectory();
    } catch {
      continue;
    }
    if (stale || isFolder) {
      try {
        rmSync(path, { recursive: true, force: true });
      } catch (error) {
        const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
        console.warn(`${path} could not be deleted (${code}).`);
      }
    }
  }
};

/** A sink that writes a file, made executable once written. */
const fileSink = (path: string): Sink => {
  const writer = Bun.file(path).writer();
  return {
    write: (chunk) => writer.write(chunk),
    end: async () => {
      await writer.end();
      chmodSync(path, 0o755);
    },
  };
};

/** A library name as BtbN's builds ship them: `libavcodec.so`, `libavcodec.so.63`, `libavcodec.so.63.36.102`. */
const LIBRARY = /^lib[\w+.-]*?\.so(?:\.\d+)*$/;

/** A library name with only its major version, the name the programs ask for: `libavcodec.so.63`. */
const MAJOR = /\.so\.\d+$/;

/**
 * Unpacks ffmpeg's shared build: `bin/ffmpeg`, `bin/ffprobe` and each library
 * of `lib/` once, under the name the programs ask for (`libavcodec.so.63`), as
 * a plain file, as the image does. Everything else is skipped. A program that
 * is not a plain file, a library link that leaves `lib/`, or any entry outside
 * the archive's folder refuses the whole archive; no link is ever written.
 *
 * @param archive - The `.tar.xz`, already checked against its checksum.
 * @param out - The folder to fill.
 * @param top - The archive's one top folder, such as `ffmpeg-N-…-linux64-gpl-shared`.
 */
export const unpackFfmpeg = async (archive: string, out: string, top: string): Promise<void> => {
  mkdirSync(join(out, "bin"), { recursive: true, mode: 0o755 });
  mkdirSync(join(out, "lib"), { recursive: true, mode: 0o755 });
  let child: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    child = Bun.spawn(["xz", "-dc", "--", archive], { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    throw new UpdateProblem("xz is not installed, so ffmpeg's archive cannot be unpacked.");
  }
  const programs = new Set<string>();
  const libraries = new Set<string>();
  const links = new Map<string, string>();
  try {
    await readTar(
      child.stdout,
      (entry) => {
        if (!entry.path.startsWith(`${top}/`)) return null;
        const inner = entry.path.slice(top.length + 1);
        if (inner === "bin/ffmpeg" || inner === "bin/ffprobe") {
          if (entry.type !== "file") {
            throw new UpdateProblem(`The archive's ${inner} is not a plain file.`);
          }
          programs.add(inner);
          return fileSink(join(out, inner));
        }
        const name = inner.startsWith("lib/") ? inner.slice(4) : null;
        if (name === null || name.includes("/") || !LIBRARY.test(name)) return null;
        if (entry.type === "file") {
          libraries.add(name);
          return fileSink(join(out, "lib", name));
        }
        if (
          entry.type === "symlink" &&
          LIBRARY.test(entry.linkTarget) &&
          !entry.linkTarget.includes("/")
        ) {
          links.set(name, entry.linkTarget);
          return null;
        }
        throw new UpdateProblem(
          `The archive's lib/${name} is a link that leaves lib/, or not a file.`,
        );
      },
      MAX_UNPACKED_BYTES,
    );
  } catch (error) {
    child.kill("SIGKILL");
    throw error instanceof UpdateProblem
      ? error
      : new UpdateProblem("ffmpeg's archive could not be unpacked.");
  }
  if ((await child.exited) !== 0)
    throw new UpdateProblem("ffmpeg's archive could not be unpacked.");
  for (const program of ["bin/ffmpeg", "bin/ffprobe"]) {
    if (!programs.has(program)) throw new UpdateProblem(`The archive has no ${program}.`);
  }

  // Each major-version link becomes the plain file it leads to, under the link's name.
  const lib = join(out, "lib");
  const placed = new Map<string, string>();
  for (const [name, target] of links) {
    if (!MAJOR.test(name)) continue;
    let file = target;
    for (let hops = 0; links.has(file) && hops < 8; hops += 1) file = links.get(file) ?? file;
    if (!libraries.has(file)) {
      throw new UpdateProblem(`The archive's lib/${name} leads to no library in lib/.`);
    }
    const already = placed.get(file);
    if (already === undefined) {
      renameSync(join(lib, file), join(lib, name));
      placed.set(file, name);
    } else {
      copyFileSync(join(lib, already), join(lib, name));
    }
  }
  // What is left under a full version is reached by no name the programs ask for.
  for (const name of libraries) {
    if (!placed.has(name) && !MAJOR.test(name)) rmSync(join(lib, name), { force: true });
  }
};

/**
 * Unpacks the one program from a zip, such as `deno`. Every entry is checked
 * first: one outside the archive's folder refuses the archive, and so does a
 * program that is a link or not a plain file. Only the program is written.
 *
 * @param archive - The zip, already checked against its checksum.
 * @param out - The folder to put the program in.
 * @param program - The program's name in the zip and in `out`.
 */
export const unpackZip = async (archive: string, out: string, program: string): Promise<void> => {
  const entries = await zipEntries(archive);
  const found = entries.filter((entry) => entry.path === program);
  const [entry] = found;
  if (entry === undefined) throw new UpdateProblem(`The archive has no ${program}.`);
  if (found.length > 1 || entry.type !== "file") {
    throw new UpdateProblem(`The archive's ${program} is not a plain file.`);
  }
  const unzipped = join(out, ".unzip");
  try {
    await new Bun.Archive(Bun.file(archive)).extract(unzipped, { glob: program });
  } catch {
    throw new UpdateProblem("The archive could not be unpacked.");
  }
  const path = join(unzipped, program);
  let isFile = false;
  try {
    isFile = lstatSync(path).isFile();
  } catch {
    // Not written: refused below.
  }
  if (!isFile) throw new UpdateProblem(`The archive's ${program} could not be unpacked.`);
  renameSync(path, join(out, program));
  chmodSync(join(out, program), 0o755);
  rmSync(unzipped, { recursive: true, force: true });
};

/** The SHA-256 the release's download must have. */
const expectedSum = async (release: FoundRelease, github: GitHub): Promise<string> => {
  if (release.checksum.kind === "digest") return release.checksum.sha256;
  const text = await github.text(release.checksum.file);
  const sum = sumFor(text, release.asset.name);
  if (sum === null) {
    throw new UpdateProblem(
      `${release.checksum.file.name} names no SHA-256 for ${release.asset.name}.`,
    );
  }
  return sum;
};

/** Says that the new copy does not run, with a hint when the volume may forbid running programs. */
const doesNotRun = (spec: ToolSpec, reason: string): UpdateProblem =>
  new UpdateProblem(
    reason.includes("could not be started")
      ? `The new ${spec.name} does not run: ${reason} If the data volume is mounted noexec, set TOOLS_DIR to a folder that may run programs.`
      : `The new ${spec.name} does not run: ${reason}`,
  );

/**
 * Downloads, checks and installs a release, then makes it the update in use:
 *
 * 1. the checksum (from the release's checksum file, or GitHub's digest);
 * 2. the download, streamed into `.incoming-<uuid>/` and hashed as it comes,
 *    compared with that checksum ("The download did not match its checksum.");
 * 3. only the expected entries unpacked, as plain files, mode 755;
 * 4. the version command run from there, which must print the release's version;
 * 5. `tool.json` written, the folder moved to `<tag>/` beside `current`, and
 *    `current` swapped to it.
 *
 * A release already installed under its tag is used as it is: its folder may
 * be in use. Fails with an {@link UpdateProblem}, leaving the update in use as it was.
 */
export const installRelease = async (
  spec: ToolSpec,
  release: FoundRelease,
  options: InstallOptions,
): Promise<void> => {
  if (spec.updater === null) throw new UpdateProblem(`${spec.name} is not updated from this page.`);
  assertInside(release.tag);
  if (release.tag.includes("/") || release.tag.startsWith(".")) {
    throw new UpdateProblem("The release's tag cannot name a folder.");
  }
  const folder = updatesFolder(spec, options.toolsDir);
  const final = join(folder, release.tag);
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  if (existsSync(final)) {
    swapCurrent(folder, release.tag);
    return;
  }
  const incoming = join(folder, `${INCOMING}${crypto.randomUUID()}`);
  mkdirSync(incoming, { mode: 0o700 });
  try {
    const expected = await expectedSum(release, options.github);
    const download = join(incoming, "download");
    const actual = await options.github.download(release.asset, download);
    if (actual !== expected) throw new UpdateProblem("The download did not match its checksum.");

    const out = join(incoming, release.tag);
    mkdirSync(out, { mode: 0o755 });
    switch (spec.updater.unpack) {
      case "file":
        renameSync(download, join(out, spec.inFolder));
        chmodSync(join(out, spec.inFolder), 0o755);
        break;
      case "ffmpeg":
        await unpackFfmpeg(download, out, release.asset.name.replace(/\.tar\.xz$/, ""));
        break;
      case "zip":
        await unpackZip(download, out, spec.inFolder);
        break;
    }

    const program = join(out, spec.inFolder);
    const probe = await probeVersion(spec, program, options.timeoutMs);
    if (probe.status !== "ok") throw doesNotRun(spec, probe.reason);
    const companions = await checkCompanions(spec, program, options.timeoutMs);
    if (companions !== null && companions.status !== "ok")
      throw doesNotRun(spec, companions.reason);
    if (!spec.updater.printed(probe.version, release.version)) {
      throw new UpdateProblem(
        `The new ${spec.name} says it is ${probe.version}, not ${release.version}; it was not installed.`,
      );
    }
    const manifest: ToolManifest = {
      version: probe.version,
      tag: release.tag,
      publishedAt: release.publishedAt,
      sha256: actual,
      installedAt: options.now().toISOString(),
    };
    writeFileSync(join(out, "tool.json"), `${JSON.stringify(manifest)}\n`, { mode: 0o644 });
    chmodSync(out, 0o755);
    renameSync(out, final);
    swapCurrent(folder, release.tag);
  } finally {
    rmSync(incoming, { recursive: true, force: true });
  }
};
