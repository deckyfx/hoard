import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readRelease, readUpdate, toolLocation, toolLocations } from "./paths.ts";
import { ARIA2, DENO, FFMPEG, QUICKJS, YTDLP } from "./specs.ts";
import { located } from "./tools.testing.ts";
import type { ToolLocation } from "./version.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-tool-paths-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A `tool.json` as `src/scripts/fetch-tools.sh` writes it, for QuickJS-NG 0.19.0 on x86_64. */
const MANIFEST =
  '{ "version": "0.19.0", "tag": "v0.19.0", "publishedAt": "2026-12-23T22:59:14Z", ' +
  '"sha256": "a3ccc5e977de30b9441a9100fa07479f2e307330d9df6cd62dec0ea7e14393cb" }\n';

/** A folder under the test root holding `files`. */
const folder = (name: string, files: Readonly<Record<string, string>> = {}): string => {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
  return path;
};

describe("a tool.json", () => {
  test("gives the release's tag and publish time", () => {
    expect(readRelease(folder("valid", { "tool.json": MANIFEST }))).toEqual({
      tag: "v0.19.0",
      publishedAt: "2026-12-23T22:59:14Z",
    });
  });

  test("that is not there gives no release, quietly", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect(readRelease(folder("empty"))).toBeNull();
    expect(readRelease(join(root, "no-such-folder"))).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test.skipIf(Bun.which("mkfifo") === null)(
    "that is a pipe is not read, so it cannot hold the start",
    () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const path = folder("pipe");
      Bun.spawnSync(["mkfifo", join(path, "tool.json")]);
      expect(readRelease(path)).toBeNull();
      expect(warn).toHaveBeenLastCalledWith(
        `${join(path, "tool.json")} is not a file; its release is not shown.`,
      );
      warn.mockRestore();
    },
  );

  test("that is not valid gives no release, with a warning", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    for (const [name, text] of [
      ["not-json", "version=0.19.0"],
      ["no-tag", '{ "version": "0.19.0", "publishedAt": "x", "sha256": "' + "a".repeat(64) + '" }'],
      ["bad-sha", MANIFEST.replace("a3ccc5e9", "A3CCC5E9")],
    ] as const) {
      const path = folder(name, { "tool.json": text });
      expect([name, readRelease(path)]).toEqual([name, null]);
      expect(warn).toHaveBeenLastCalledWith(
        `${join(path, "tool.json")} is not a valid tool.json; its release is not shown.`,
      );
    }
    warn.mockRestore();
  });
});

describe("where a program is", () => {
  const image = folder("image");
  folder("image/quickjs", { "tool.json": MANIFEST });

  test("is the image's folder, with its release, when nothing is set", () => {
    expect(toolLocation(QUICKJS, undefined, image)).toEqual(
      located(join(image, "quickjs", "qjs"), "image", {
        tag: "v0.19.0",
        publishedAt: "2026-12-23T22:59:14Z",
      }),
    );
    // No tool.json there (or no folder at all): the place still, without a release.
    expect(toolLocation(YTDLP, "", image)).toEqual(
      located(join(image, "yt-dlp", "yt-dlp"), "image", null),
    );
  });

  test("for aria2 is the image's link when it is there, else aria2c on the PATH", () => {
    expect(toolLocation(ARIA2, undefined, image)).toEqual(located("aria2c", "path", null));
    const linked = folder("linked");
    folder("linked/aria2");
    // As in the image: a link to the package's aria2c elsewhere.
    const packaged = join(folder("usr-bin"), "aria2c");
    writeFileSync(packaged, "");
    chmodSync(packaged, 0o755);
    symlinkSync(packaged, join(linked, "aria2", "aria2c"));
    expect(toolLocation(ARIA2, undefined, linked)).toEqual(
      located(join(linked, "aria2", "aria2c"), "image", null),
    );
  });

  test("for aria2 is aria2c on the PATH when the image's entry cannot run or is a folder", () => {
    const onPath: ToolLocation = located("aria2c", "path", null);
    const notRunnable = folder("not-runnable/aria2", { aria2c: "" });
    chmodSync(join(notRunnable, "aria2c"), 0o644);
    expect(toolLocation(ARIA2, undefined, join(root, "not-runnable"))).toEqual(onPath);
    folder("a-folder/aria2/aria2c");
    expect(toolLocation(ARIA2, undefined, join(root, "a-folder"))).toEqual(onPath);
    const broken = folder("broken-link/aria2");
    symlinkSync(join(root, "nowhere", "aria2c"), join(broken, "aria2c"));
    expect(toolLocation(ARIA2, undefined, join(root, "broken-link"))).toEqual(onPath);
  });

  test("for the others is the image's place even when nothing is there: no PATH fallback", () => {
    expect(toolLocation(FFMPEG, undefined, join(root, "no-image"))).toEqual(
      located(join(root, "no-image", "ffmpeg", "bin", "ffmpeg"), "image", null),
    );
  });

  test("is the set path when one is set, without a release even beside a tool.json", () => {
    const own = folder("own-qjs", { "tool.json": MANIFEST, qjs: "" });
    expect(toolLocation(QUICKJS, join(own, "qjs"), image)).toEqual(
      located(join(own, "qjs"), "env", null),
    );
    // A path where nothing is stays as given: the version command says it is missing.
    expect(toolLocation(YTDLP, "/nowhere/yt-dlp", image)).toEqual(
      located("/nowhere/yt-dlp", "env", null),
    );
  });

  test("may be set as the folder that holds ffmpeg and ffprobe", () => {
    const own = folder("own-ffmpeg", { ffmpeg: "", ffprobe: "" });
    expect(toolLocation(FFMPEG, own, image).path).toBe(join(own, "ffmpeg"));
    expect(toolLocation(FFMPEG, join(own, "ffmpeg"), image).path).toBe(join(own, "ffmpeg"));
    // Laid out as the image's (and .tools/'s) shared build: bin/ beside lib/.
    const shared = folder("shared-ffmpeg");
    folder("shared-ffmpeg/bin", { ffmpeg: "", ffprobe: "" });
    folder("shared-ffmpeg/lib", { "libavcodec.so.63": "" });
    expect(toolLocation(FFMPEG, shared, image).path).toBe(join(shared, "bin", "ffmpeg"));
    // "." is that folder by its full path, never a bare name looked up on the PATH.
    const cwd = process.cwd();
    process.chdir(own);
    try {
      expect(toolLocation(FFMPEG, ".", image).path).toBe(join(own, "ffmpeg"));
    } finally {
      process.chdir(cwd);
    }
    // Only ffmpeg takes a folder; for the others a folder is a path like any other.
    expect(toolLocation(QUICKJS, own, image).path).toBe(own);
  });

  test("in a set folder is the layout that holds both programs, not a leftover bin/ffmpeg", () => {
    // Both beside each other, and a bin/ffmpeg without its ffprobe: the complete pair wins.
    const leftover = folder("leftover-ffmpeg", { ffmpeg: "", ffprobe: "" });
    folder("leftover-ffmpeg/bin", { ffmpeg: "" });
    expect(toolLocation(FFMPEG, leftover, image).path).toBe(join(leftover, "ffmpeg"));
    // Both layouts complete: the image's (bin/) wins.
    const both = folder("both-ffmpeg", { ffmpeg: "", ffprobe: "" });
    folder("both-ffmpeg/bin", { ffmpeg: "", ffprobe: "" });
    expect(toolLocation(FFMPEG, both, image).path).toBe(join(both, "bin", "ffmpeg"));
    // Neither complete: bin/ffmpeg as before, so the check names the missing ffprobe there.
    const neither = folder("neither-ffmpeg", { ffmpeg: "" });
    folder("neither-ffmpeg/bin", { ffmpeg: "" });
    expect(toolLocation(FFMPEG, neither, image).path).toBe(join(neither, "bin", "ffmpeg"));
    const rootOnly = folder("root-only-ffmpeg", { ffmpeg: "" });
    expect(toolLocation(FFMPEG, rootOnly, image).path).toBe(join(rootOnly, "ffmpeg"));
  });

  test("is found for every program, each by its own variable", () => {
    expect(toolLocations({ ytdlp: "/srv/yt-dlp", aria2: "" }, image)).toEqual({
      aria2: located("aria2c", "path", null),
      ytdlp: located("/srv/yt-dlp", "env", null),
      ffmpeg: located(join(image, "ffmpeg", "bin", "ffmpeg"), "image", null),
      quickjs: located(join(image, "quickjs", "qjs"), "image", {
        tag: "v0.19.0",
        publishedAt: "2026-12-23T22:59:14Z",
      }),
      // Not in the image, and no tools folder to find an install in.
      deno: {
        path: join(image, "deno", "current", "deno"),
        source: "data",
        release: null,
        installed: false,
        installedAt: null,
        unusedUpdate: null,
      },
    });
  });
});

/** A `tool.json` for an update from the Tools page. */
const updateManifest = (tag: string, publishedAt: string): string =>
  JSON.stringify({
    version: tag.replace(/^v/, ""),
    tag,
    publishedAt,
    sha256: "b".repeat(64),
    installedAt: "2026-12-24T10:01:00.000Z",
  });

/** An update of `program` in `toolsDir`, at `<folder>/<tag>/`, named by `current`. */
const installed = (toolsDir: string, name: string, program: string, tag: string, at: string) => {
  const versioned = folder(`${toolsDir}/${name}/${tag}`, {
    "tool.json": updateManifest(tag, at),
    [program]: "",
  });
  symlinkSync(tag, join(root, toolsDir, name, "current"));
  return versioned;
};

describe("an update on the data volume", () => {
  const image = folder("image-with-updates");
  folder("image-with-updates/quickjs", { "tool.json": MANIFEST, qjs: "" });

  test("is used when it was published no earlier than the image's copy, by its own folder", () => {
    const tools = join(root, "tools-newer");
    const versioned = installed("tools-newer", "quickjs", "qjs", "v0.20.0", "2026-12-24T09:00:00Z");
    expect(toolLocation(QUICKJS, undefined, image, tools)).toEqual({
      path: join(versioned, "qjs"),
      source: "data",
      release: { tag: "v0.20.0", publishedAt: "2026-12-24T09:00:00Z" },
      installed: true,
      installedAt: "2026-12-24T10:01:00.000Z",
      unusedUpdate: null,
    });
    // The same release as the image's: the update is used (not older).
    const same = join(root, "tools-same");
    installed("tools-same", "quickjs", "qjs", "v0.19.0", "2026-12-23T22:59:14Z");
    expect(toolLocation(QUICKJS, undefined, image, same).source).toBe("data");
  });

  test("older than the image's copy is not used, and named as unused", () => {
    const tools = join(root, "tools-older");
    installed("tools-older", "quickjs", "qjs", "v0.18.0", "2026-11-01T00:00:00Z");
    expect(toolLocation(QUICKJS, undefined, image, tools)).toEqual({
      path: join(image, "quickjs", "qjs"),
      source: "image",
      release: { tag: "v0.19.0", publishedAt: "2026-12-23T22:59:14Z" },
      installed: true,
      installedAt: null,
      unusedUpdate: { tag: "v0.18.0", publishedAt: "2026-11-01T00:00:00Z" },
    });
  });

  test("gives way to the variable's path", () => {
    const tools = join(root, "tools-pinned");
    installed("tools-pinned", "quickjs", "qjs", "v0.20.0", "2026-12-24T09:00:00Z");
    expect(toolLocation(QUICKJS, "/srv/qjs", image, tools)).toEqual(
      located("/srv/qjs", "env", null),
    );
  });

  test("is never looked for for aria2, which follows the image", () => {
    const tools = join(root, "tools-aria2");
    installed("tools-aria2", "aria2", "aria2c", "v1.38.0", "2026-12-24T09:00:00Z");
    expect(toolLocation(ARIA2, undefined, image, tools).source).toBe("path");
  });

  test("named by a current that is not Hoard's is passed over, with a warning", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const tools = folder("tools-odd");
    folder("tools-odd/quickjs");
    symlinkSync("/etc", join(tools, "quickjs", "current"));
    expect(readUpdate(QUICKJS, tools)).toBeNull();
    expect(warn).toHaveBeenLastCalledWith(
      `${join(tools, "quickjs", "current")} does not name a folder beside it; the update is not used.`,
    );
    folder("tools-odd/yt-dlp/current");
    expect(readUpdate(YTDLP, tools)).toBeNull();
    // A link to a folder without a valid tool.json: no update either.
    folder("tools-odd/ffmpeg/autobuild-x");
    symlinkSync("autobuild-x", join(tools, "ffmpeg", "current"));
    expect(readUpdate(FFMPEG, tools)).toBeNull();
    expect(toolLocation(QUICKJS, undefined, image, tools).source).toBe("image");
    warn.mockRestore();
  });

  test("is the only copy of Deno: not installed until there is one", () => {
    const none = folder("tools-no-deno");
    expect(toolLocation(DENO, undefined, image, none)).toEqual({
      path: join(none, "deno", "current", "deno"),
      source: "data",
      release: null,
      installed: false,
      installedAt: null,
      unusedUpdate: null,
    });
    const tools = join(root, "tools-deno");
    const versioned = installed("tools-deno", "deno", "deno", "v2.9.10", "2026-12-22T15:00:04Z");
    expect(toolLocation(DENO, undefined, image, tools)).toMatchObject({
      path: join(versioned, "deno"),
      source: "data",
      installed: true,
    });
    expect(toolLocation(DENO, "/usr/bin/deno", image, tools)).toEqual(
      located("/usr/bin/deno", "env", null),
    );
  });
});
