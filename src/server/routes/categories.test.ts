import { describe, expect, test } from "bun:test";

import { BUILT_IN_CATEGORIES, type Category } from "../../domain/Category.ts";
import type { Job } from "../../domain/Job.ts";
import { createApp } from "../app.ts";
import { call, signIn, TEST_KEY, TEST_ORIGIN, testRuntime } from "../testing.ts";

const comics = { name: "Comics", icon: "book", extensions: ["cbz"], folder: "Comics" };

const signedIn = async () => {
  const app = createApp(testRuntime());
  return { app, admin: { cookie: await signIn(app), origin: TEST_ORIGIN } };
};

describe("categories", () => {
  test("any caller reads them; only the admin changes them, a key not even with a bad body", async () => {
    const { app, admin } = await signedIn();
    expect((await call(app, "/api/categories")).status).toBe(401);
    for (const auth of [admin, { key: TEST_KEY }]) {
      expect(await (await call(app, "/api/categories", auth)).json()).toEqual(BUILT_IN_CATEGORIES);
    }
    for (const [method, path] of [
      ["POST", "/api/categories"],
      ["PUT", "/api/categories/video"],
      ["DELETE", "/api/categories/video"],
    ] as const) {
      const response = await call(app, path, {
        method,
        key: TEST_KEY,
        ...(method === "DELETE" ? {} : { body: { nonsense: true } }),
      });
      expect(response.status).toBe(401);
    }
    // From another site, with the cookie.
    const crossed = { method: "POST", body: comics, ...admin, origin: "http://evil.example" };
    expect((await call(app, "/api/categories", crossed)).status).toBe(403);
  });

  test("are made, changed and deleted, and a refusal says why", async () => {
    const { app, admin } = await signedIn();
    const made = await call(app, "/api/categories", { method: "POST", body: comics, ...admin });
    expect(made.status).toBe(200);
    const { id } = (await made.json()) as Category;

    const again = await call(app, "/api/categories", {
      method: "POST",
      body: { ...comics, name: "More comics" },
      ...admin,
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({
      error: "CategoryRefused",
      detail: "cbz belongs to Comics",
    });

    const put = (path: string, body: object) =>
      call(app, `/api/categories/${path}`, { method: "PUT", body, ...admin });
    expect(await (await put(id, { ...comics, folder: "" })).json()).toMatchObject({ folder: "" });
    expect((await put("gone", comics)).status).toBe(404);
    expect((await put(id, { ...comics, icon: "nope" })).status).toBe(422);

    const drop = (path: string) =>
      call(app, `/api/categories/${path}`, { method: "DELETE", ...admin });
    expect(await (await drop(id)).json()).toEqual({ removed: true });
    expect((await drop(id)).status).toBe(404);
    expect((await drop("other")).status).toBe(409);
  });

  test("a job is put in one by a key or the admin", async () => {
    const { app } = await signedIn();
    const body = { url: "https://files.example/a.zip" };
    const added = await call(app, "/api/jobs", { method: "POST", key: TEST_KEY, body });
    const { id } = (await added.json()) as Job;
    const put = (job: string, category: unknown, key = TEST_KEY) =>
      call(app, `/api/jobs/${job}/category`, { method: "POST", key, body: { category } });
    expect(await (await put(id, "music")).json()).toMatchObject({ id, category: "music" });
    expect((await put(id, null)).status).toBe(422);
    expect((await put("gone", "music")).status).toBe(404);
    expect((await put(id, "music", "hk_wrong")).status).toBe(401);
  });
});
