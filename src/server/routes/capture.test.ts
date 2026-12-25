import { describe, expect, test } from "bun:test";

import { DEFAULT_CAPTURE_RULES as RULES } from "../../domain/captureMatch.ts";
import { createApp } from "../app.ts";
import { call, signIn, TEST_KEY, TEST_ORIGIN, testRuntime } from "../testing.ts";

const path = "/api/capture";

describe("capture rules", () => {
  test("are read with a key and changed only by the admin", async () => {
    const app = createApp(testRuntime());
    const admin = { cookie: await signIn(app), origin: TEST_ORIGIN };
    expect((await call(app, path)).status).toBe(401);
    expect(await (await call(app, path, { key: TEST_KEY })).json()).toEqual(RULES);

    const body = { ...RULES, fileTypes: [".ZIP"], neverSites: ["https://a.test/x"] };
    expect((await call(app, path, { method: "PUT", body, key: TEST_KEY })).status).toBe(401);
    const put = await call(app, path, { method: "PUT", body, ...admin });
    const kept = { ...RULES, fileTypes: ["zip"], neverSites: ["a.test"] };
    expect(await put.json()).toEqual(kept);
    expect(await (await call(app, path, { key: TEST_KEY })).json()).toEqual(kept);
  });

  test("say what is wrong with them, and stay as they were", async () => {
    const app = createApp(testRuntime());
    const admin = { cookie: await signIn(app), origin: TEST_ORIGIN };
    const refused = await call(app, path, {
      method: "PUT",
      body: { ...RULES, mimeTypes: ["zip"] },
      ...admin,
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      error: "CaptureRulesRefused",
      detail: '"zip" is not a MIME type, such as application/zip',
    });
    expect(await (await call(app, path, admin)).json()).toEqual(RULES);
  });
});
