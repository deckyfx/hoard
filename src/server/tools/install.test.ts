import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type FoundRelease, GitHub, UpdateProblem } from "./github.ts";
import { installRelease, PREVIOUS, pruneUpdates, removeCurrent } from "./install.ts";
import { CURRENT, readManifest } from "./paths.ts";
import { DENO, FFMPEG, QUICKJS, type ToolSpec, YTDLP } from "./specs.ts";
import {
  type FakeGitHub,
  sha256,
  startFakeGitHub,
  type TarInput,
  tarOf,
  xz,
  zipOf,
} from "./tools.testing.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-install-"));
let fake: FakeGitHub;
let github: GitHub;
beforeAll(async () => {
  fake = await startFakeGitHub();
  github = new GitHub(fake.options);
});
afterAll(async () => {
  await fake.close();
  rmSync(root, { recursive: true, force: true });
});

/** A fresh tools folder for one test. */
const toolsDir = (name: string): string => join(root, name);

const NOW = new Date("2026-12-24T10:01:00.000Z");

/** A shell script that prints `output`, as a stand-in program. */
const program = (output: string): string => `#!/bin/sh\nprintf '%s\\n' '${output}'\n`;

/**
 * A release of `asset` with `body`, served by the fake, checked against a
 * checksum file `SUMS` holding `sum` (its real SHA-256 unless given).
 */
const served = (
  tag: string,
  version: string,
  asset: string,
  body: string | Uint8Array,
  sum?: string,
) => {
  // Each release's own copy, so two releases of one asset name do not overwrite each other.
  fake.redirects.set(
    `/owner/repo/releases/download/${tag}/${asset}`,
    `http://localhost:${fake.port}/files/${tag}/${asset}`,
  );
  fake.files.set(`/files/${tag}/${asset}`, { body });
  fake.files.set(`/files/SUMS-${tag}`, { body: `${sum ?? sha256(body)}  ${asset}\n` });
  const found: FoundRelease = {
    tag,
    publishedAt: "2026-12-24T00:05:00Z",
    version,
    asset: { name: asset, url: fake.url(tag, asset), size: body.length },
    checksum: { kind: "file", file: { name: `SUMS-${tag}`, url: fake.url(tag, `SUMS-${tag}`) } },
  };
  return found;
};

/** Installs and returns the problem it failed with, or `null`. */
const install = async (
  spec: ToolSpec,
  found: FoundRelease,
  dir: string,
): Promise<string | null> => {
  try {
    await installRelease(spec, found, { github, toolsDir: dir, timeoutMs: 5000, now: () => NOW });
    return null;
  } catch (error) {
    if (error instanceof UpdateProblem) return error.message;
    throw error;
  }
};

/** What is in a program's updates folder, without the links' targets. */
const listing = (dir: string, folder: string): ReadonlyArray<string> =>
  existsSync(join(dir, folder)) ? readdirSync(join(dir, folder)).sort() : [];

describe("an update of a single program", () => {
  test("lands in <tag>/ with its tool.json, mode 755, and current names it", async () => {
    const dir = toolsDir("single");
    const found = served(
      "2026.12.24.000101",
      "2026.12.24.000101",
      "yt-dlp_linux",
      program("2026.12.24.000101"),
    );
    expect(await install(YTDLP, found, dir)).toBeNull();
    const folder = join(dir, "yt-dlp", "2026.12.24.000101");
    expect(statSync(join(folder, "yt-dlp")).mode & 0o777).toBe(0o755);
    expect(readManifest(folder)).toEqual({
      version: "2026.12.24.000101",
      tag: "2026.12.24.000101",
      publishedAt: "2026-12-24T00:05:00Z",
      sha256: sha256(program("2026.12.24.000101")),
      installedAt: "2026-12-24T10:01:00.000Z",
    });
    expect(readlinkSync(join(dir, "yt-dlp", CURRENT))).toBe("2026.12.24.000101");
    // Nothing else: the .incoming folder is gone, and no previous yet.
    expect(listing(dir, "yt-dlp")).toEqual(["2026.12.24.000101", CURRENT]);
  });

  test("that does not match its checksum is deleted, and nothing changes", async () => {
    const dir = toolsDir("mismatch");
    const found = served(
      "2026.12.24.000102",
      "2026.12.24.000102",
      "yt-dlp_linux",
      program("x"),
      "f".repeat(64),
    );
    expect(await install(YTDLP, found, dir)).toBe("The download did not match its checksum.");
    expect(listing(dir, "yt-dlp")).toEqual([]);
  });

  test("with no sum for it in the checksum file is refused", async () => {
    const dir = toolsDir("no-sum");
    const found = served("2026.12.24.000103", "2026.12.24.000103", "yt-dlp_linux", program("x"));
    fake.files.set("/files/SUMS-2026.12.24.000103", { body: `${"a".repeat(64)}  yt-dlp\n` });
    expect(await install(YTDLP, found, dir)).toBe(
      "SUMS-2026.12.24.000103 names no SHA-256 for yt-dlp_linux.",
    );
    expect(listing(dir, "yt-dlp")).toEqual([]);
  });

  test("that prints another version, or does not run, is not installed", async () => {
    const dir = toolsDir("wrong-version");
    const found = served(
      "2026.12.24.000104",
      "2026.12.24.000104",
      "yt-dlp_linux",
      program("2020.01.01"),
    );
    expect(await install(YTDLP, found, dir)).toBe(
      "The new yt-dlp says it is 2020.01.01, not 2026.12.24.000104; it was not installed.",
    );
    const broken = served(
      "2026.12.24.000105",
      "2026.12.24.000105",
      "yt-dlp_linux",
      "#!/hoard/none\n",
    );
    expect(await install(YTDLP, broken, dir)).toStartWith("The new yt-dlp does not run: ");
    expect(await install(YTDLP, broken, dir)).toContain(
      "set TOOLS_DIR to a folder that may run programs",
    );
    expect(listing(dir, "yt-dlp")).toEqual([]);
  });

  test("with a QuickJS-NG digest is checked against it", async () => {
    const dir = toolsDir("digest");
    fake.files.set("/files/qjs-linux-x86_64", { body: program("0.20.0") });
    const found: FoundRelease = {
      tag: "v0.20.0",
      publishedAt: "2026-12-24T09:00:00Z",
      version: "0.20.0",
      asset: { name: "qjs-linux-x86_64", url: fake.url("v0.20.0", "qjs-linux-x86_64"), size: 1 },
      checksum: { kind: "digest", sha256: sha256(program("0.20.0")) },
    };
    expect(await install(QUICKJS, found, dir)).toBeNull();
    expect(existsSync(join(dir, "quickjs", "v0.20.0", "qjs"))).toBe(true);
    expect(
      await install(
        QUICKJS,
        { ...found, tag: "v0.20.1", checksum: { kind: "digest", sha256: "0".repeat(64) } },
        dir,
      ),
    ).toBe("The download did not match its checksum.");
  });
});

describe("current and previous", () => {
  test("swap atomically to each new update; previous names the one before", async () => {
    const dir = toolsDir("swap");
    const first = served(
      "2026.12.24.000201",
      "2026.12.24.000201",
      "yt-dlp_linux",
      program("2026.12.24.000201"),
    );
    const second = served(
      "2026.12.24.000202",
      "2026.12.24.000202",
      "yt-dlp_linux",
      program("2026.12.24.000202"),
    );
    expect(await install(YTDLP, first, dir)).toBeNull();
    expect(await install(YTDLP, second, dir)).toBeNull();
    const folder = join(dir, "yt-dlp");
    expect(lstatSync(join(folder, CURRENT)).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(folder, CURRENT))).toBe("2026.12.24.000202");
    expect(readlinkSync(join(folder, PREVIOUS))).toBe("2026.12.24.000201");
    // No temporary links are left behind.
    expect(listing(dir, "yt-dlp")).toEqual([
      "2026.12.24.000201",
      "2026.12.24.000202",
      CURRENT,
      PREVIOUS,
    ]);
    // The same release again uses its folder as it is: a running download may use it.
    expect(await install(YTDLP, first, dir)).toBeNull();
    expect(readlinkSync(join(folder, CURRENT))).toBe("2026.12.24.000201");
    expect(readlinkSync(join(folder, PREVIOUS))).toBe("2026.12.24.000202");
  });

  test("going back to the image's copy keeps the folder, named by previous", async () => {
    const dir = toolsDir("revert");
    const found = served(
      "2026.12.24.000301",
      "2026.12.24.000301",
      "yt-dlp_linux",
      program("2026.12.24.000301"),
    );
    expect(await install(YTDLP, found, dir)).toBeNull();
    expect(removeCurrent(YTDLP, dir)).toBe(true);
    const folder = join(dir, "yt-dlp");
    expect(existsSync(join(folder, CURRENT))).toBe(false);
    expect(readlinkSync(join(folder, PREVIOUS))).toBe("2026.12.24.000301");
    expect(existsSync(join(folder, "2026.12.24.000301", "yt-dlp"))).toBe(true);
    expect(removeCurrent(YTDLP, dir)).toBe(false);
  });

  test("at start, all but the current and previous updates and any leftovers are deleted", () => {
    const dir = toolsDir("prune");
    const folder = join(dir, "yt-dlp");
    for (const tag of ["2026.12.01.1", "2026.12.02.1", "2026.12.03.1", ".incoming-abc"]) {
      mkdirSync(join(folder, tag), { recursive: true });
    }
    symlinkSync("2026.12.03.1", join(folder, CURRENT));
    symlinkSync("2026.12.02.1", join(folder, PREVIOUS));
    symlinkSync("2026.12.01.1", join(folder, "current.tmp-1234"));
    // A link elsewhere is not followed, only removed if it is a leftover.
    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(folder, "odd-link"));
    pruneUpdates(YTDLP, dir);
    expect(listing(dir, "yt-dlp")).toEqual([
      "2026.12.02.1",
      "2026.12.03.1",
      CURRENT,
      "odd-link",
      PREVIOUS,
    ]);
    expect(existsSync(outside)).toBe(true);
    // Nothing there at all is fine.
    pruneUpdates(YTDLP, toolsDir("never-made"));
  });
});

/** ffmpeg's shared build for `build`, as BtbN lays it out, with `extra` entries. */
const ffmpegTar = (
  build: string,
  extra: ReadonlyArray<TarInput> = [],
  replace: Partial<Record<string, TarInput>> = {},
) => {
  const top = `ffmpeg-${build}-linux64-gpl-shared`;
  const base: ReadonlyArray<TarInput> = [
    { path: `${top}/`, type: "directory" },
    { path: `${top}/LICENSE.txt`, data: "GPL" },
    { path: `${top}/bin/`, type: "directory" },
    {
      path: `${top}/bin/ffmpeg`,
      data: program(`ffmpeg version ${build}-20261224 Copyright`),
      mode: 0o755,
    },
    { path: `${top}/bin/ffplay`, data: "player", mode: 0o755 },
    {
      path: `${top}/bin/ffprobe`,
      data: program(`ffprobe version ${build}-20261224 Copyright`),
      mode: 0o755,
    },
    { path: `${top}/lib/`, type: "directory" },
    { path: `${top}/lib/libavcodec.so`, type: "symlink", linkTarget: "libavcodec.so.63.36.102" },
    { path: `${top}/lib/libavcodec.so.63`, type: "symlink", linkTarget: "libavcodec.so.63.36.102" },
    { path: `${top}/lib/libavcodec.so.63.36.102`, data: "codec" },
    { path: `${top}/lib/libavutil.so.61`, type: "symlink", linkTarget: "libavutil.so.61.22.101" },
    { path: `${top}/lib/libavutil.so.61.22.101`, data: "util" },
    { path: `${top}/lib/pkgconfig/libavcodec.pc`, data: "pc" },
  ];
  const entries = [...base, ...extra].map(
    (entry) => replace[entry.path.slice(top.length + 1)] ?? entry,
  );
  return { top, bytes: xz(tarOf(entries)) };
};

describe("an update of ffmpeg", () => {
  const BUILD = "N-130600-gabcdef0123";
  const asset = (build: string) => `ffmpeg-${build}-linux64-gpl-shared.tar.xz`;

  test("keeps only the two programs and each library under its major name, as plain files", async () => {
    const dir = toolsDir("ffmpeg");
    const { bytes } = ffmpegTar(BUILD);
    const found = served("autobuild-2026-12-24-12-40", BUILD, asset(BUILD), bytes);
    expect(await install(FFMPEG, found, dir)).toBeNull();
    const folder = join(dir, "ffmpeg", "autobuild-2026-12-24-12-40");
    expect(readdirSync(folder).sort()).toEqual(["bin", "lib", "tool.json"]);
    expect(readdirSync(join(folder, "bin")).sort()).toEqual(["ffmpeg", "ffprobe"]);
    expect(readdirSync(join(folder, "lib")).sort()).toEqual([
      "libavcodec.so.63",
      "libavutil.so.61",
    ]);
    for (const name of ["libavcodec.so.63", "libavutil.so.61"]) {
      expect(lstatSync(join(folder, "lib", name)).isFile()).toBe(true);
    }
    expect(readFileSync(join(folder, "lib", "libavcodec.so.63"), "utf8")).toBe("codec");
    expect(readManifest(folder)?.version).toBe(`${BUILD}-20261224`);
  });

  test("is refused for an entry outside its folder, or a program or library that is a link", async () => {
    const dir = toolsDir("ffmpeg-hostile");
    const cases: ReadonlyArray<readonly [string, Uint8Array, string]> = [
      [
        "N-1-g000000a",
        ffmpegTar("N-1-g000000a", [{ path: "../evil", data: "x" }]).bytes,
        "The archive holds an entry outside its folder: ../evil.",
      ],
      [
        "N-2-g000000b",
        ffmpegTar("N-2-g000000b", [{ path: "/etc/evil", data: "x" }]).bytes,
        "The archive holds an entry outside its folder: /etc/evil.",
      ],
      [
        "N-3-g000000c",
        ffmpegTar("N-3-g000000c", [], {
          "bin/ffmpeg": {
            path: "ffmpeg-N-3-g000000c-linux64-gpl-shared/bin/ffmpeg",
            type: "symlink",
            linkTarget: "/bin/sh",
          },
        }).bytes,
        "The archive's bin/ffmpeg is not a plain file.",
      ],
      [
        "N-4-g000000d",
        ffmpegTar("N-4-g000000d", [], {
          "lib/libavutil.so.61": {
            path: "ffmpeg-N-4-g000000d-linux64-gpl-shared/lib/libavutil.so.61",
            type: "symlink",
            linkTarget: "../../../etc/passwd",
          },
        }).bytes,
        "The archive's lib/libavutil.so.61 is a link that leaves lib/, or not a file.",
      ],
      [
        "N-5-g000000e",
        ffmpegTar("N-5-g000000e", [], {
          "bin/ffprobe": {
            path: "ffmpeg-N-5-g000000e-linux64-gpl-shared/bin/ffprobe.txt",
            data: "x",
          },
        }).bytes,
        "The archive has no bin/ffprobe.",
      ],
    ];
    for (const [build, bytes, reason] of cases) {
      const found = served(
        `autobuild-2026-12-2${build.slice(2, 3)}-00-00`,
        build,
        asset(build),
        bytes,
      );
      expect([build, await install(FFMPEG, found, dir)]).toEqual([build, reason]);
    }
    expect(listing(dir, "ffmpeg")).toEqual([]);
    expect(existsSync(join(root, "evil"))).toBe(false);
  });

  test("that is not a tar file is refused", async () => {
    const dir = toolsDir("ffmpeg-garbage");
    const found = served(
      "autobuild-2026-12-24-00-01",
      "N-9-g0000009",
      asset("N-9-g0000009"),
      xz(new TextEncoder().encode("x".repeat(600))),
    );
    expect(await install(FFMPEG, found, dir)).toBe("The archive is not a valid tar file.");
    const notXz = served(
      "autobuild-2026-12-24-00-02",
      "N-8-g0000008",
      asset("N-8-g0000008"),
      "plain text",
    );
    expect(await install(FFMPEG, notXz, dir)).toBe("ffmpeg's archive could not be unpacked.");
    expect(listing(dir, "ffmpeg")).toEqual([]);
  });
});

describe("an install of Deno", () => {
  const ASSET = "deno-x86_64-unknown-linux-gnu.zip";
  const DENO_OUT = "deno 2.9.10 (stable, release, x86_64-unknown-linux-gnu)";

  test("keeps only deno from its zip", async () => {
    const dir = toolsDir("deno");
    const zip = zipOf([
      { name: "deno", data: program(DENO_OUT), mode: 0o100755 },
      { name: "README", data: "hi", mode: 0o100644 },
    ]);
    expect(await install(DENO, served("v2.9.10", "2.9.10", ASSET, zip), dir)).toBeNull();
    const folder = join(dir, "deno", "v2.9.10");
    expect(readdirSync(folder).sort()).toEqual(["deno", "tool.json"]);
    expect(statSync(join(folder, "deno")).mode & 0o777).toBe(0o755);
    expect(readManifest(folder)?.version).toBe("2.9.10");
  });

  test("is refused for an entry outside its folder, or a deno that is a link", async () => {
    const dir = toolsDir("deno-hostile");
    const outside = zipOf([
      { name: "deno", data: program(DENO_OUT), mode: 0o100755 },
      { name: "../evil", data: "x", mode: 0o100644 },
    ]);
    expect(await install(DENO, served("v2.9.11", "2.9.11", ASSET, outside), dir)).toBe(
      "The archive holds an entry outside its folder: ../evil.",
    );
    const absolute = zipOf([{ name: "/deno", data: program(DENO_OUT), mode: 0o100755 }]);
    expect(await install(DENO, served("v2.9.12", "2.9.12", ASSET, absolute), dir)).toBe(
      "The archive holds an entry outside its folder: /deno.",
    );
    const link = zipOf([{ name: "deno", data: "/bin/sh", mode: 0o120777 }]);
    expect(await install(DENO, served("v2.9.13", "2.9.13", ASSET, link), dir)).toBe(
      "The archive's deno is not a plain file.",
    );
    const none = zipOf([{ name: "denort", data: "x", mode: 0o100755 }]);
    expect(await install(DENO, served("v2.9.14", "2.9.14", ASSET, none), dir)).toBe(
      "The archive has no deno.",
    );
    expect(await install(DENO, served("v2.9.15", "2.9.15", ASSET, "not a zip"), dir)).toBe(
      "The archive is not a valid zip file.",
    );
    expect(listing(dir, "deno")).toEqual([]);
  });
});
