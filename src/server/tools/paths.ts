/**
 * Where each program is: the operator's variable, else Hoard's own copy (an
 * update on the data volume, or the image's), with the release it came from.
 */
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { Option, Schema } from "effect";

import type { ToolId, ToolRelease } from "../../domain/Tools.ts";
import { ARIA2, DENO, FFMPEG, QUICKJS, type ToolSpec, YTDLP } from "./specs.ts";
import type { ToolLocation } from "./version.ts";

/** Where each program is. */
export type ToolLocations = Readonly<Record<ToolId, ToolLocation>>;

/** The paths the operator set, by tool; an empty or absent one means Hoard's own copy. */
export type ToolPins = Readonly<Partial<Record<ToolId, string>>>;

/**
 * The `tool.json` beside each program: the release it came from and the
 * SHA-256 it was checked against. The image build writes it
 * (`src/scripts/fetch-tools.sh`), and so does an update from the Tools page,
 * which adds when it was installed.
 */
export const ToolManifest = Schema.Struct({
  version: Schema.String,
  tag: Schema.String,
  publishedAt: Schema.String,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  /** When the Tools page installed it, as an ISO 8601 time; the image's has none. */
  installedAt: Schema.optionalKey(Schema.String),
});

/** Decoded form of {@link ToolManifest}. */
export type ToolManifest = typeof ToolManifest.Type;

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(ToolManifest));

/**
 * The whole `tool.json` in `folder`. `null` when there is none, and also, with
 * a warning, when it cannot be read or is not a valid `tool.json`.
 *
 * @param folder - The folder that holds the program and its `tool.json`.
 */
export const readManifest = (folder: string): ToolManifest | null => {
  const file = join(folder, "tool.json");
  let text: string;
  try {
    // Only a regular file is read: a pipe or a device there could hold the start.
    if (!statSync(file).isFile()) {
      console.warn(`${file} is not a file; its release is not shown.`);
      return null;
    }
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      console.warn(`${file} could not be read (${String(code)}); its release is not shown.`);
    }
    return null;
  }
  return Option.match(decodeManifest(text), {
    onNone: () => {
      console.warn(`${file} is not a valid tool.json; its release is not shown.`);
      return null;
    },
    onSome: (manifest) => manifest,
  });
};

/**
 * The release named by `tool.json` in `folder`. `null` when there is none, and
 * also, with a warning, when it cannot be read or is not a valid `tool.json`:
 * the program still runs, only its release is not shown.
 *
 * @param folder - The folder that holds the program and its `tool.json`.
 */
export const readRelease = (folder: string): ToolRelease | null => {
  const manifest = readManifest(folder);
  return manifest === null ? null : { tag: manifest.tag, publishedAt: manifest.publishedAt };
};

/** The link in a program's folder on the data volume that names the update in use. */
export const CURRENT = "current";

/** An update installed from the Tools page, as `current` names it. */
export interface InstalledUpdate {
  /** Its own versioned folder, such as `<tools dir>/ffmpeg/autobuild-2026-12-23-12-40`. */
  readonly folder: string;
  readonly manifest: ToolManifest;
}

/**
 * The update that `current` names in `<toolsDir>/<spec's folder>`, or `null`
 * when there is none. A `current` that is not a link to a folder beside it
 * with a valid `tool.json` is passed over, with a warning: the image's copy is used.
 *
 * @param spec - The program.
 * @param toolsDir - The tools folder on the data volume: `TOOLS_DIR`, `<data dir>/tools` unless set.
 */
export const readUpdate = (spec: ToolSpec, toolsDir: string): InstalledUpdate | null => {
  const link = join(toolsDir, spec.imageFolder, CURRENT);
  let target: string;
  try {
    if (!lstatSync(link).isSymbolicLink()) {
      console.warn(`${link} is not a link; the update it should name is not used.`);
      return null;
    }
    target = readlinkSync(link);
  } catch {
    // No update installed.
    return null;
  }
  // Hoard writes a bare folder name; anything else was not made by it.
  if (target.includes("/") || target === "." || target === "..") {
    console.warn(`${link} does not name a folder beside it; the update is not used.`);
    return null;
  }
  const folder = join(dirname(link), target);
  const manifest = readManifest(folder);
  return manifest === null ? null : { folder, manifest };
};

/** Whether `update` was published no earlier than the image's `release`, so it is the one used. */
const notOlder = (update: ToolManifest, release: ToolRelease | null): boolean => {
  if (release === null) return true;
  const updated = Date.parse(update.publishedAt);
  const image = Date.parse(release.publishedAt);
  // A time that does not parse never hides the image's copy.
  return Number.isFinite(updated) && Number.isFinite(image) && updated >= image;
};

/**
 * Whether a regular file is there, through links, and may be run; a broken
 * link, a folder or a file without the execute bit is not.
 */
const runnable = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Whether the program and all its companions are in `folder`. */
const complete = (spec: ToolSpec, folder: string): boolean =>
  [spec.program, ...spec.companions.map((companion) => companion.program)].every((program) =>
    existsSync(join(folder, program)),
  );

/**
 * A set path. For a tool with companions a folder means the program in it:
 * laid out as the image's (`bin/ffmpeg`) when that layout holds it and all its
 * companions, else directly inside when that does, so a leftover `bin/ffmpeg`
 * without `bin/ffprobe` does not hide a complete pair beside it. When neither
 * is complete the image's layout wins if its program is there, so the check
 * names what is missing.
 */
const pinnedPath = (spec: ToolSpec, pin: string): string => {
  if (spec.companions.length === 0) return pin;
  try {
    if (!statSync(pin).isDirectory()) return pin;
  } catch {
    // Nothing there: the version command says so.
    return pin;
  }
  // Absolute, so a folder such as "." never becomes a bare name looked up on the PATH.
  const laidOut = resolve(pin, spec.inFolder);
  const direct = resolve(pin, spec.program);
  if (complete(spec, dirname(laidOut))) return laidOut;
  if (complete(spec, dirname(direct))) return direct;
  return existsSync(laidOut) ? laidOut : direct;
};

/** A place chosen by the operator or found on the `PATH`: nothing of Hoard's own. */
const elsewhere = (path: string, source: "env" | "path"): ToolLocation => ({
  path,
  source,
  release: null,
  installed: true,
  installedAt: null,
  unusedUpdate: null,
});

/**
 * Where one program is. A set path wins (source `env`). Else an update from
 * the Tools page in `toolsDir`, when it was published no earlier than the
 * image's copy (source `data`; its versioned folder, never through `current`,
 * so a running download keeps it when `current` moves on). Else the image's
 * copy in its folder under `imageDir`, with the release from the `tool.json`
 * there (source `image`), and an older update named as unused. Only aria2
 * falls back to the `PATH` when that copy is not a file it may run (source
 * `path`); for the others the image's place stays, and the version command
 * says it is missing. A program the image does not have (Deno) is not
 * installed until the Tools page installs it.
 *
 * @param spec - The program.
 * @param pin - The path the operator set; empty or `undefined` when unset.
 * @param imageDir - The image's tools folder: `TOOLS_IMAGE_DIR`, `/opt/hoard/tools` unless set.
 * @param toolsDir - The tools folder on the data volume; `null` when updates are not looked for.
 */
export const toolLocation = (
  spec: ToolSpec,
  pin: string | undefined,
  imageDir: string,
  toolsDir: string | null = null,
): ToolLocation => {
  if (pin) return elsewhere(pinnedPath(spec, pin), "env");
  const update = spec.updater === null || toolsDir === null ? null : readUpdate(spec, toolsDir);
  const folder = join(imageDir, spec.imageFolder);
  const release = spec.onDemand ? null : readRelease(folder);
  if (update !== null && notOlder(update.manifest, release)) {
    return {
      path: join(update.folder, spec.inFolder),
      source: "data",
      release: { tag: update.manifest.tag, publishedAt: update.manifest.publishedAt },
      installed: true,
      installedAt: update.manifest.installedAt ?? null,
      unusedUpdate: null,
    };
  }
  if (spec.onDemand) {
    return {
      path: join(toolsDir ?? imageDir, spec.imageFolder, CURRENT, spec.inFolder),
      source: "data",
      release: null,
      installed: false,
      installedAt: null,
      unusedUpdate: null,
    };
  }
  const path = join(folder, spec.inFolder);
  if (spec.pathFallback && !runnable(path)) return elsewhere(spec.program, "path");
  return {
    path,
    source: "image",
    release,
    installed: true,
    installedAt: null,
    unusedUpdate:
      update === null
        ? null
        : { tag: update.manifest.tag, publishedAt: update.manifest.publishedAt },
  };
};

/**
 * Where every program is; see {@link toolLocation}.
 *
 * @param pins - The paths the operator set, by tool.
 * @param imageDir - The image's tools folder.
 * @param toolsDir - The tools folder on the data volume; `null` when updates are not looked for.
 */
export const toolLocations = (
  pins: ToolPins,
  imageDir: string,
  toolsDir: string | null = null,
): ToolLocations => ({
  aria2: toolLocation(ARIA2, pins.aria2, imageDir, toolsDir),
  ytdlp: toolLocation(YTDLP, pins.ytdlp, imageDir, toolsDir),
  ffmpeg: toolLocation(FFMPEG, pins.ffmpeg, imageDir, toolsDir),
  quickjs: toolLocation(QUICKJS, pins.quickjs, imageDir, toolsDir),
  deno: toolLocation(DENO, pins.deno, imageDir, toolsDir),
});
