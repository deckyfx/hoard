import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readRelease, toolLocation, toolLocations } from "./paths.ts";
import { ARIA2, FFMPEG, QUICKJS, YTDLP } from "./specs.ts";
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
    expect(toolLocation(QUICKJS, undefined, image)).toEqual({
      path: join(image, "quickjs", "qjs"),
      source: "image",
      release: { tag: "v0.19.0", publishedAt: "2026-12-23T22:59:14Z" },
    });
    // No tool.json there (or no folder at all): the place still, without a release.
    expect(toolLocation(YTDLP, "", image)).toEqual({
      path: join(image, "yt-dlp", "yt-dlp"),
      source: "image",
      release: null,
    });
  });

  test("for aria2 is the image's link when it is there, else aria2c on the PATH", () => {
    expect(toolLocation(ARIA2, undefined, image)).toEqual({
      path: "aria2c",
      source: "path",
      release: null,
    });
    const linked = folder("linked");
    folder("linked/aria2");
    // As in the image: a link to the package's aria2c elsewhere.
    const packaged = join(folder("usr-bin"), "aria2c");
    writeFileSync(packaged, "");
    chmodSync(packaged, 0o755);
    symlinkSync(packaged, join(linked, "aria2", "aria2c"));
    expect(toolLocation(ARIA2, undefined, linked)).toEqual({
      path: join(linked, "aria2", "aria2c"),
      source: "image",
      release: null,
    });
  });

  test("for aria2 is aria2c on the PATH when the image's entry cannot run or is a folder", () => {
    const onPath: ToolLocation = { path: "aria2c", source: "path", release: null };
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
    expect(toolLocation(FFMPEG, undefined, join(root, "no-image"))).toEqual({
      path: join(root, "no-image", "ffmpeg", "bin", "ffmpeg"),
      source: "image",
      release: null,
    });
  });

  test("is the set path when one is set, without a release even beside a tool.json", () => {
    const own = folder("own-qjs", { "tool.json": MANIFEST, qjs: "" });
    expect(toolLocation(QUICKJS, join(own, "qjs"), image)).toEqual({
      path: join(own, "qjs"),
      source: "env",
      release: null,
    });
    // A path where nothing is stays as given: the version command says it is missing.
    expect(toolLocation(YTDLP, "/nowhere/yt-dlp", image)).toEqual({
      path: "/nowhere/yt-dlp",
      source: "env",
      release: null,
    });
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

  test("is found for every program, each by its own variable", () => {
    expect(toolLocations({ ytdlp: "/srv/yt-dlp", aria2: "" }, image)).toEqual({
      aria2: { path: "aria2c", source: "path", release: null },
      ytdlp: { path: "/srv/yt-dlp", source: "env", release: null },
      ffmpeg: { path: join(image, "ffmpeg", "bin", "ffmpeg"), source: "image", release: null },
      quickjs: {
        path: join(image, "quickjs", "qjs"),
        source: "image",
        release: { tag: "v0.19.0", publishedAt: "2026-12-23T22:59:14Z" },
      },
    });
  });
});
