import { describe, expect, test } from "bun:test";

import { createApp } from "../app.ts";
import {
  call,
  signIn,
  TEST_KEY,
  TEST_MARKET_PLUGIN,
  TEST_ORIGIN,
  TEST_PLUGIN,
  testRuntime,
} from "../testing.ts";

const setup = async () => {
  const app = createApp(testRuntime());
  const cookie = await signIn(app);
  const send = (method: string, path: string, body?: object) =>
    call(app, path, { method, cookie, origin: TEST_ORIGIN, ...(body ? { body } : {}) });
  return { app, cookie, send };
};

describe("plugins", () => {
  test("tell the extension their sites, with its key", async () => {
    const { app } = await setup();
    const response = await call(app, "/api/plugins/sites", { key: TEST_KEY });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ match: [...TEST_PLUGIN.match] });
    expect((await call(app, "/api/plugins/sites")).status).toBe(401);
  });

  test("are otherwise for the signed-in admin only", async () => {
    const { app } = await setup();
    for (const [method, path, body] of [
      ["GET", "/api/plugins"],
      ["GET", "/api/plugins/market"],
      ["POST", "/api/plugins/market/refresh"],
      ["POST", "/api/plugins/preview", { address: "a/b" }],
      ["POST", "/api/plugins", { source: "a/b", tag: "v1.0.0", digest: "" }],
      ["PATCH", "/api/plugins/player", { enabled: false }],
      ["POST", "/api/plugins/player/previous"],
      ["DELETE", "/api/plugins/player"],
    ] as const) {
      const extra = body === undefined ? {} : { body };
      expect((await call(app, path, { method, key: TEST_KEY, ...extra })).status).toBe(401);
      expect((await call(app, path, { method, ...extra })).status).toBe(401);
    }
  });

  test("a change from another site's page is refused", async () => {
    const { app, cookie } = await setup();
    const response = await call(app, "/api/plugins", {
      method: "POST",
      cookie,
      origin: "https://evil.example",
      body: { source: TEST_MARKET_PLUGIN.source, tag: "v0.3.0", digest: "digest of 0.3.0" },
    });
    expect(response.status).toBe(403);
  });

  test("are listed, installed, turned off, updated, taken back and removed", async () => {
    const { send } = await setup();
    const list = async () => (await send("GET", "/api/plugins")).json();
    expect(await list()).toEqual([TEST_PLUGIN]);
    for (const response of [
      await send("GET", "/api/plugins/market"),
      await send("POST", "/api/plugins/market/refresh"),
    ]) {
      expect(await response.json()).toMatchObject({
        current: true,
        plugins: [{ id: "player" }, { id: "clips" }],
      });
    }

    const preview = await send("POST", "/api/plugins/preview", {
      address: `https://github.com/${TEST_PLUGIN.source}`,
    });
    expect(await preview.json()).toMatchObject({ installed: "1.0.0", version: "1.1.0" });
    const off = await send("PATCH", "/api/plugins/player", { enabled: false });
    expect(await off.json()).toMatchObject({ enabled: false });
    const release = { source: TEST_PLUGIN.source, tag: "v1.1.0" };
    // Not what the preview showed.
    const other = await send("POST", "/api/plugins", { ...release, digest: "other" });
    expect(other.status).toBe(422);
    const updated = await send("POST", "/api/plugins", { ...release, digest: "digest of 1.1.0" });
    expect(await updated.json()).toMatchObject({ version: "1.1.0", previousVersion: "1.0.0" });
    const back = await send("POST", "/api/plugins/player/previous");
    expect(await back.json()).toMatchObject({ version: "1.0.0" });
    expect(await (await send("DELETE", "/api/plugins/player")).json()).toEqual({ removed: true });
    expect(await list()).toEqual([]);
  });

  test("say what is wrong", async () => {
    const { send } = await setup();
    const nowhere = await send("POST", "/api/plugins/preview", { address: "https://a.example" });
    expect(nowhere.status).toBe(422);
    expect(await nowhere.json()).toMatchObject({ detail: "No plugin found there." });
    expect((await send("DELETE", "/api/plugins/none")).status).toBe(404);
    expect((await send("PATCH", "/api/plugins/player", { enabled: "yes" })).status).toBe(422);
  });
});
