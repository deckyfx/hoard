import { treaty } from "@elysiajs/eden";
import { describe, expect, test } from "bun:test";

import packageJson from "../../package.json" with { type: "json" };
import { createApp } from "./app.ts";
import { TEST_KEY, testRuntime } from "./testing.ts";

const job = { url: "https://example.com/a.iso", tags: ["iso"], cookies: [] };

/** An Eden client over a fresh in-memory app, signed with `key`. */
const client = (key?: string) =>
  treaty(createApp(testRuntime()), key ? { headers: { authorization: `Bearer ${key}` } } : {});

describe("server", () => {
  test("reports health without a key", async () => {
    expect((await client().api.health.get()).data).toEqual({
      status: "ok",
      name: "hoard",
      version: packageJson.version,
    });
  });

  test("serves the web page", async () => {
    // Over a socket: only there does Bun turn the HTML import into a page.
    const app = createApp(testRuntime()).listen({ hostname: "127.0.0.1", port: 0 });
    const response = await fetch(`http://127.0.0.1:${app.server?.port}/`);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("<title>Hoard</title>");
    await app.stop(true);
  });

  test("answers 404 for an unknown API path", async () => {
    const app = createApp(testRuntime());
    expect((await app.handle(new Request("http://localhost/api/nope"))).status).toBe(404);
  });

  test("refuses a missing or unknown key", async () => {
    expect((await client().api.jobs.get()).status).toBe(401);
    expect((await client("hk_unknown").api.jobs.post(job)).status).toBe(401);
  });

  test("adds a job, changes it and streams it", async () => {
    const api = client(TEST_KEY).api;
    const created = (await api.jobs.post(job)).data;
    if (!created || !("id" in created)) throw new Error("no job");

    expect((await api.jobs({ id: created.id }).pause.post()).status).toBe(200);
    expect((await api.jobs({ id: created.id }).pause.post()).status).toBe(409);

    const events = (await api.jobs({ id: created.id }).events.get()).data;
    if (!events || !(Symbol.asyncIterator in events)) throw new Error("no stream");
    const states: string[] = [];
    for await (const event of events) states.push(event.data.state);
    expect(states).toEqual(["paused"]);
  });

  test("answers 404 for an unknown job", async () => {
    expect((await client(TEST_KEY).api.jobs({ id: "nope" }).get()).status).toBe(404);
  });
});
