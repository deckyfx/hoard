import { describe, expect, test } from "bun:test";

import type { ToolList } from "../../domain/Tools.ts";
import { createApp } from "../app.ts";
import { call, memoryStorage, signIn, TEST_KEY, TEST_TOOLS, testRuntime } from "../testing.ts";

/** aria2 set by its variable, and nothing at that path. */
const MISSING: ToolList = [
  {
    id: "aria2",
    name: "aria2",
    role: "Direct links",
    version: null,
    status: "missing",
    reason: "Nothing found at /opt/aria2c.",
    source: "env",
    updatable: false,
  },
];

describe("tools", () => {
  test("list each program for the admin", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const response = await call(app, "/api/tools", { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([...TEST_TOOLS]);

    const missing = createApp(testRuntime(memoryStorage, MISSING));
    const listed = await call(missing, "/api/tools", { cookie: await signIn(missing) });
    expect(await listed.json()).toEqual([...MISSING]);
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
