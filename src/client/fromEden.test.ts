import { treaty } from "@elysiajs/eden";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";

import type { App } from "../server/app.ts";
import { createApp } from "../server/app.ts";
import { testRuntime } from "../server/testing.ts";
import { fromEden } from "./fromEden.ts";

describe("fromEden", () => {
  test("reports status 0 when nothing answered", async () => {
    // Port 1 is privileged and unused, so the connection is refused.
    const api = treaty<App>("http://127.0.0.1:1");
    const error = await Effect.runPromise(Effect.flip(fromEden(() => api.api.health.get())));
    expect(error.status).toBe(0);
  });

  test("keeps the status of a server that did answer", async () => {
    const api = treaty(createApp(testRuntime()));
    const error = await Effect.runPromise(Effect.flip(fromEden(() => api.api.jobs.get())));
    expect(error.status).toBe(401);
  });
});
