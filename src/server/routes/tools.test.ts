import { describe, expect, test } from "bun:test";

import type { ToolList } from "../../domain/Tools.ts";
import { createApp } from "../app.ts";
import {
  call,
  memoryStorage,
  signIn,
  TEST_KEY,
  TEST_LATEST,
  TEST_ORIGIN,
  TEST_TOOLS,
  testRuntime,
} from "../testing.ts";

/** The image's programs, but yt-dlp set by its variable and nothing at that path. */
const MISSING: ToolList = TEST_TOOLS.map((tool) =>
  tool.id === "ytdlp"
    ? {
        ...tool,
        version: null,
        status: "missing",
        reason: "Nothing found at /opt/yt-dlp.",
        source: "env",
        release: null,
      }
    : tool,
);

describe("tools", () => {
  test("list each program for the admin", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const response = await call(app, "/api/tools", { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([...TEST_TOOLS]);
    expect(TEST_TOOLS.map((tool) => tool.id)).toEqual([
      "aria2",
      "ytdlp",
      "ffmpeg",
      "quickjs",
      "deno",
    ]);

    const missing = createApp(testRuntime(memoryStorage, MISSING));
    const withMissing = await call(missing, "/api/tools", { cookie: await signIn(missing) });
    expect(withMissing.status).toBe(200);
    expect(await withMissing.json()).toEqual([...MISSING]);
  });

  test("are for the admin only: a key gets 401, as with the settings", async () => {
    const app = createApp(testRuntime());
    const keyed = await call(app, "/api/tools", { key: TEST_KEY });
    expect(keyed.status).toBe(401);
    const settings = await call(app, "/api/settings", { key: TEST_KEY });
    expect(await keyed.json()).toEqual(await settings.json());
  });

  test("refuse a caller who is not signed in", async () => {
    const app = createApp(testRuntime());
    const anonymous = await call(app, "/api/tools");
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ error: "Unauthorized" });
    const stale = await call(app, "/api/tools", { cookie: "hoard_session=not-a-session" });
    expect(stale.status).toBe(401);
  });
});

describe("tool updates", () => {
  /** A signed-in admin's request that changes something, from the dashboard's origin. */
  const admin = async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const send = (method: string, path: string, body?: object) =>
      call(app, path, { method, cookie, origin: TEST_ORIGIN, ...(body ? { body } : {}) });
    return { app, cookie, send };
  };

  test("a check answers the program with what GitHub has, and the list keeps it", async () => {
    const { app, cookie, send } = await admin();
    const checked = await send("POST", "/api/tools/ytdlp/check");
    expect(checked.status).toBe(200);
    expect(await checked.json()).toMatchObject({ id: "ytdlp", latest: TEST_LATEST.ytdlp });
    const list: ToolList = await (await call(app, "/api/tools", { cookie })).json();
    expect(list.find((tool) => tool.id === "ytdlp")?.latest).toEqual(TEST_LATEST.ytdlp);
  });

  test("an update answers the program as updated, and restarts running downloads only when asked", async () => {
    const { send } = await admin();
    const updated = await send("POST", "/api/tools/quickjs/update", { version: "0.20.0" });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      tool: { id: "quickjs", source: "data", version: "0.20.0" },
      restarted: 0,
    });
    const restarted = await send("POST", "/api/tools/quickjs/update", { restartRunning: true });
    expect(await restarted.json()).toMatchObject({ restarted: 0 });
    // Back to the image's copy.
    const removed = await send("DELETE", "/api/tools/quickjs/override");
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      id: "quickjs",
      source: "image",
      version: "0.19.0",
    });
  });

  test("of aria2 is refused (422), of an unknown tool is 404, and a bad body is 422", async () => {
    const { send } = await admin();
    const aria2 = await send("POST", "/api/tools/aria2/update", {});
    expect(aria2.status).toBe(422);
    expect(await aria2.json()).toEqual({
      error: "ToolNotUpdatable",
      detail: "aria2 is updated with the Hoard image.",
    });
    const unknown = await send("POST", "/api/tools/curl/check");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "ToolNotFound", detail: "No such tool" });
    expect((await send("POST", "/api/tools/ytdlp/update", { version: "../x" })).status).toBe(422);
  });

  test("the EJS choice takes Deno only once it is installed", async () => {
    const { app, cookie, send } = await admin();
    expect(await (await call(app, "/api/tools/ejs", { cookie })).json()).toEqual({
      engine: "quickjs",
    });
    const early = await send("PUT", "/api/tools/ejs", { engine: "deno" });
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({
      error: "EjsEngineUnavailable",
      detail: "Deno is not installed, or does not run",
    });
    expect((await send("POST", "/api/tools/deno/update", {})).status).toBe(200);
    const chosen = await send("PUT", "/api/tools/ejs", { engine: "deno" });
    expect(chosen.status).toBe(200);
    expect(await chosen.json()).toEqual({ engine: "deno" });
    expect((await send("PUT", "/api/tools/ejs", { engine: "bun" })).status).toBe(422);
    // Removing Deno goes back to QuickJS-NG.
    expect((await send("DELETE", "/api/tools/deno/override")).status).toBe(200);
    expect(await (await call(app, "/api/tools/ejs", { cookie })).json()).toEqual({
      engine: "quickjs",
    });
  });

  test("are for the admin only, and a signed-in change needs the dashboard's origin", async () => {
    const app = createApp(testRuntime());
    for (const [method, path] of [
      ["POST", "/api/tools/ytdlp/check"],
      ["POST", "/api/tools/ytdlp/update"],
      ["DELETE", "/api/tools/ytdlp/override"],
      ["GET", "/api/tools/ejs"],
      ["PUT", "/api/tools/ejs"],
    ] as const) {
      const keyed = await call(app, path, { method, key: TEST_KEY, body: {} });
      expect([path, keyed.status]).toEqual([path, 401]);
    }
    const cookie = await signIn(app);
    const foreign = await call(app, "/api/tools/ytdlp/check", {
      method: "POST",
      cookie,
      origin: "https://elsewhere.example",
    });
    expect(foreign.status).toBe(403);
  });
});
