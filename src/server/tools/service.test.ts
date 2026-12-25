import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Effect, Exit, Layer, ManagedRuntime, Option } from "effect";

import type { ToolId } from "../../domain/Tools.ts";
import { memorySettings } from "../jobs/testKit.testing.ts";
import { ToolPaths } from "../ports/ToolPaths.ts";
import { Tools } from "../ports/Tools.ts";
import { GitHub } from "./github.ts";
import type { ToolPins } from "./paths.ts";
import { CHECK_TTL_MS, locator, toolsLayer } from "./service.ts";
import { type FakeGitHub, sha256, startFakeGitHub, zipOf } from "./tools.testing.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-tools-service-"));
let fake: FakeGitHub;
const warn = spyOn(console, "warn").mockImplementation(() => {});
beforeAll(async () => {
  fake = await startFakeGitHub();
});
afterAll(async () => {
  await fake.close();
  warn.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

/** A shell script that prints `output`. */
const program = (output: string): string => `#!/bin/sh\nprintf '%s\\n' '${output}'\n`;

/** Writes an executable file. */
const executable = (path: string, body: string): string => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
};

/** The image's tools folder: yt-dlp and QuickJS-NG with their tool.json, no ffmpeg. */
const image = join(root, "image");
executable(join(image, "yt-dlp", "yt-dlp"), program("2026.12.22.232701"));
writeFileSync(
  join(image, "yt-dlp", "tool.json"),
  JSON.stringify({
    version: "2026.12.22.232701",
    tag: "2026.12.22.232701",
    publishedAt: "2026-12-22T23:34:13Z",
    sha256: "a".repeat(64),
  }),
);
executable(join(image, "quickjs", "qjs"), program("0.19.0"));
const aria2 = executable(join(root, "aria2c"), program("aria2 version 1.37.0"));

const YTDLP_TAG = "2026.12.24.000101";
const YTDLP_BODY = program(YTDLP_TAG);
const DENO_ZIP = zipOf([
  {
    name: "deno",
    data: program("deno 2.9.10 (stable, release, x86_64-unknown-linux-gnu)"),
    mode: 0o100755,
  },
]);

/** A release on the fake GitHub; each asset is served and named in the release. */
const release = (
  tag: string,
  publishedAt: string,
  assets: Readonly<Record<string, string | Uint8Array>>,
) => {
  for (const [name, body] of Object.entries(assets)) fake.files.set(`/files/${name}`, { body });
  return {
    tag_name: tag,
    published_at: publishedAt,
    assets: Object.entries(assets).map(([name, body]) => ({
      name,
      size: body.length,
      browser_download_url: fake.url(tag, name),
      digest: `sha256:${sha256(body)}`,
    })),
  };
};

beforeAll(() => {
  fake.api.set(
    "/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest",
    release(YTDLP_TAG, "2026-12-24T00:05:00Z", {
      "yt-dlp_linux": YTDLP_BODY,
      "yt-dlp_linux_aarch64": YTDLP_BODY,
      "SHA2-256SUMS": `${sha256(YTDLP_BODY)}  yt-dlp_linux\n${sha256(YTDLP_BODY)}  yt-dlp_linux_aarch64\n`,
    }),
  );
  fake.api.set(
    "/repos/denoland/deno/releases/latest",
    release("v2.9.10", "2026-12-22T15:00:04Z", {
      "deno-x86_64-unknown-linux-gnu.zip": DENO_ZIP,
      "deno-x86_64-unknown-linux-gnu.zip.sha256sum": `${sha256(DENO_ZIP)}  deno-x86_64-unknown-linux-gnu.zip\n`,
      "deno-aarch64-unknown-linux-gnu.zip": DENO_ZIP,
      "deno-aarch64-unknown-linux-gnu.zip.sha256sum": `${sha256(DENO_ZIP)}  deno-aarch64-unknown-linux-gnu.zip\n`,
    }),
  );
});

/** A running Tools service over the image above, a tools folder of its own and a clock to move. */
const start = (name: string, pins: ToolPins = { aria2 }) => {
  const toolsDir = join(root, name);
  const clock = { now: new Date("2026-12-24T10:00:00.000Z") };
  const settings = memorySettings();
  const runtime = ManagedRuntime.make(
    toolsLayer({
      toolsDir,
      locate: locator(pins, image, toolsDir),
      github: new GitHub(fake.options),
      timeoutMs: 5000,
      now: () => clock.now,
    }).pipe(Layer.provide(settings.layer)),
  );
  const tools = <A, E>(use: (tools: Tools["Service"]) => Effect.Effect<A, E>) =>
    runtime.runPromiseExit(Tools.use(use));
  const paths = <A>(use: (paths: ToolPaths["Service"]) => Effect.Effect<A>) =>
    runtime.runPromise(ToolPaths.use(use));
  const info = async (id: ToolId) =>
    (await runtime.runPromise(Tools.use((service) => service.list))).find((tool) => tool.id === id);
  return { toolsDir, clock, settings, runtime, tools, paths, info };
};

/** The failure's tag and fields, for an exit that failed. */
const failure = <A, E>(exit: Exit.Exit<A, E>): E | null =>
  Option.getOrNull(Exit.findErrorOption(exit));

describe("a check for updates", () => {
  test("asks GitHub once per 10 minutes, and lists what it found", async () => {
    const service = start("check");
    const asks = () =>
      fake.seen.filter((path) => path === "/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest")
        .length;
    const before = asks();
    const checked = await service.tools((tools) => tools.check("ytdlp"));
    expect(Exit.isSuccess(checked) && checked.value.latest).toEqual({
      version: YTDLP_TAG,
      publishedAt: "2026-12-24T00:05:00Z",
      checkedAt: "2026-12-24T10:00:00.000Z",
    });
    expect((await service.info("ytdlp"))?.latest?.version).toBe(YTDLP_TAG);
    service.clock.now = new Date(service.clock.now.getTime() + CHECK_TTL_MS - 1);
    await service.tools((tools) => tools.check("ytdlp"));
    expect(asks()).toBe(before + 1);
    service.clock.now = new Date(service.clock.now.getTime() + 1);
    await service.tools((tools) => tools.check("ytdlp"));
    expect(asks()).toBe(before + 2);
    await service.runtime.dispose();
  });

  test("is refused for aria2 and for a program set by its variable", async () => {
    const service = start("not-updatable", { aria2, ytdlp: join(image, "yt-dlp", "yt-dlp") });
    expect(failure(await service.tools((tools) => tools.check("aria2")))).toMatchObject({
      _tag: "ToolNotUpdatable",
      reason: "aria2 is updated with the Hoard image.",
    });
    expect(failure(await service.tools((tools) => tools.update("ytdlp", undefined)))).toMatchObject(
      {
        _tag: "ToolNotUpdatable",
        reason: "yt-dlp is set by YTDLP_PATH; Hoard does not update it.",
      },
    );
    expect((await service.info("ytdlp"))?.updatable).toBe(false);
    expect((await service.info("quickjs"))?.updatable).toBe(true);
    await service.runtime.dispose();
  });

  test("that GitHub cannot answer fails in plain words", async () => {
    const service = start("github-down");
    // QuickJS-NG's releases are not on the fake: GitHub answers 404.
    expect(failure(await service.tools((tools) => tools.check("quickjs")))).toMatchObject({
      _tag: "ToolUpdateFailed",
      id: "quickjs",
      reason: "GitHub answered 404.",
    });
    await service.runtime.dispose();
  });
});

describe("an update", () => {
  test("is used from the next spawn on, by its own folder, and listed as updated", async () => {
    const service = start("update");
    const fromImage = join(image, "yt-dlp", "yt-dlp");
    expect(await service.paths((paths) => paths.path("ytdlp"))).toBe(fromImage);
    const updated = await service.tools((tools) => tools.update("ytdlp", YTDLP_TAG));
    expect(Exit.isSuccess(updated)).toBe(true);
    const versioned = join(service.toolsDir, "yt-dlp", YTDLP_TAG, "yt-dlp");
    expect(await service.paths((paths) => paths.path("ytdlp"))).toBe(versioned);
    expect(await service.info("ytdlp")).toMatchObject({
      version: YTDLP_TAG,
      status: "ok",
      source: "data",
      release: { tag: YTDLP_TAG, publishedAt: "2026-12-24T00:05:00Z" },
      updatedAt: "2026-12-24T10:00:00.000Z",
      unusedUpdate: null,
    });

    // A start after it finds the update, as it is not older than the image's copy.
    const again = start("update");
    expect(await again.paths((paths) => paths.path("ytdlp"))).toBe(versioned);
    await again.runtime.dispose();

    // Back to the image's copy: the update's folder stays while Hoard runs.
    const removed = await service.tools((tools) => tools.removeUpdate("ytdlp"));
    expect(Exit.isSuccess(removed) && removed.value.source).toBe("image");
    expect(await service.paths((paths) => paths.path("ytdlp"))).toBe(fromImage);
    expect(existsSync(versioned)).toBe(true);
    await service.runtime.dispose();
  });

  test("runs one at a time per program: another meanwhile is busy (409)", async () => {
    const service = start("busy");
    const [first, second] = await Promise.all([
      service.tools((tools) => tools.update("ytdlp", undefined)),
      service.tools((tools) => tools.update("ytdlp", undefined)),
    ]);
    expect(Exit.isSuccess(first)).toBe(true);
    expect(failure(second)).toMatchObject({ _tag: "ToolBusy", id: "ytdlp" });
    // Another program is not held up.
    const [ytdlp, deno] = await Promise.all([
      service.tools((tools) => tools.check("ytdlp")),
      service.tools((tools) => tools.check("deno")),
    ]);
    expect([Exit.isSuccess(ytdlp), Exit.isSuccess(deno)]).toEqual([true, true]);
    await service.runtime.dispose();
  });

  test("of a version that is no longer the newest is refused", async () => {
    const service = start("changed");
    expect(
      failure(await service.tools((tools) => tools.update("ytdlp", "2026.12.23.1"))),
    ).toMatchObject({
      _tag: "ToolVersionChanged",
      latest: YTDLP_TAG,
    });
    expect((await service.info("ytdlp"))?.source).toBe("image");
    await service.runtime.dispose();
  });
});

describe("Deno and the EJS choice", () => {
  test("Deno is chosen only once installed; removing it goes back to QuickJS-NG", async () => {
    const service = start("deno");
    const qjs = join(image, "quickjs", "qjs");
    expect(await service.info("deno")).toMatchObject({
      status: "missing",
      source: "data",
      onDemand: true,
      reason: "Not installed. Install it from this page to use it.",
    });
    expect(failure(await service.tools((tools) => tools.setEjs("deno")))).toMatchObject({
      _tag: "EjsEngineUnavailable",
    });
    expect(await service.paths((paths) => paths.jsRuntime)).toEqual({
      engine: "quickjs",
      path: qjs,
    });

    expect(Exit.isSuccess(await service.tools((tools) => tools.update("deno", "2.9.10")))).toBe(
      true,
    );
    const deno = join(service.toolsDir, "deno", "v2.9.10", "deno");
    expect(await service.info("deno")).toMatchObject({
      status: "ok",
      version: "2.9.10",
      source: "data",
    });
    const chosen = await service.tools((tools) => tools.setEjs("deno"));
    expect(Exit.isSuccess(chosen) && chosen.value).toEqual({ engine: "deno" });
    expect(await service.paths((paths) => paths.jsRuntime)).toEqual({ engine: "deno", path: deno });
    expect(service.settings.control.ejsEngine).toBe("deno");

    const removed = await service.tools((tools) => tools.removeUpdate("deno"));
    expect(Exit.isSuccess(removed) && removed.value.status).toBe("missing");
    expect(service.settings.control.ejsEngine).toBe("quickjs");
    expect(await service.paths((paths) => paths.jsRuntime)).toEqual({
      engine: "quickjs",
      path: qjs,
    });
    await service.runtime.dispose();
  });

  test("a choice that cannot be read right now is the last one read, so no download fails", async () => {
    const service = start("deno-storage");
    await service.tools((tools) => tools.update("deno", undefined));
    await service.tools((tools) => tools.setEjs("deno"));
    service.settings.control.fails = true;
    expect(await service.paths((paths) => paths.jsRuntime)).toMatchObject({ engine: "deno" });
    await service.runtime.dispose();
  });

  test("a removal that cannot be written says why, and the list says what is in use", async () => {
    const service = start("deno-locked");
    await service.tools((tools) => tools.update("deno", undefined));
    await service.tools((tools) => tools.setEjs("deno"));
    const folder = join(service.toolsDir, "deno");
    chmodSync(folder, 0o555);
    const removed = await service.tools((tools) => tools.removeUpdate("deno"));
    chmodSync(folder, 0o755);
    // Root writes anywhere, so there the removal works.
    if (process.getuid?.() !== 0) {
      expect(failure(removed)).toMatchObject({ _tag: "ToolUpdateFailed", id: "deno" });
      expect(await service.info("deno")).toMatchObject({ status: "ok" });
      // Still installed, so it stays the one chosen.
      expect(service.settings.control.ejsEngine).toBe("deno");
      expect(await service.paths((paths) => paths.jsRuntime)).toMatchObject({ engine: "deno" });
    }
    await service.runtime.dispose();
  });

  test("a chosen Deno that does not run falls back to QuickJS-NG", async () => {
    const service = start("deno-broken");
    service.settings.control.ejsEngine = "deno";
    expect(await service.paths((paths) => paths.jsRuntime)).toEqual({
      engine: "quickjs",
      path: join(image, "quickjs", "qjs"),
    });
    const ejs = await service.runtime.runPromise(Tools.use((tools) => tools.ejs));
    expect(ejs).toEqual({ engine: "deno" });
    await service.runtime.dispose();
  });
});
