import { treaty } from "@elysiajs/eden";
import { describe, expect, test } from "bun:test";
import { Effect, Fiber, Layer, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { App } from "../../../server/app.ts";
import { TEST_READ_KEY } from "../../../server/testing.ts";
import { clientConfig, HoardClient } from "../../shared/HoardClient.ts";
import type { Settings } from "../../shared/Settings.ts";
import { SAVED, testBrowser, type Setup } from "../../testing.ts";
import { JobsApi } from "./JobsApi.ts";

const input = { url: "https://a.example/2024-01-01", tags: ["2024-02-02"], cookies: [] };

/** Runs a program against {@link JobsApi} over the in-memory server. */
const run = <A, E>(program: Effect.Effect<A, E, JobsApi>, setup: Setup = {}) =>
  Effect.runPromise(
    program.pipe(Effect.provide(JobsApi.layer.pipe(Layer.provide(testBrowser(setup).layer)))),
  );

describe("JobsApi", () => {
  test("adds, reads, controls and lists jobs", async () => {
    const [created, paused, events, jobs] = await run(
      Effect.gen(function* () {
        const api = yield* JobsApi;
        const created = yield* api.create(input);
        const paused = yield* api.control(created.id, "pause");
        const events = yield* Stream.runCollect(api.events(created.id));
        return [created, paused, events, yield* api.list] as const;
      }),
    );

    expect(created.state).toBe("queued");
    expect(paused.state).toBe("paused");
    expect(events.map(({ state }) => state)).toEqual(["paused"]);
    expect(jobs.map(({ id }) => id)).toEqual([created.id]);
    // Date-like text stays text.
    expect(created.tags).toEqual(["2024-02-02"]);
    expect(typeof events[0]?.createdAt).toBe("string");
  });

  test("passes on the server's explanation", async () => {
    const missing = await run(Effect.flip(JobsApi.use((api) => api.get("nope"))));
    expect(missing).toMatchObject({ status: 404, reason: "No such job" });

    const reader: Settings = { ...SAVED, apiKey: Redacted.make(TEST_READ_KEY) };
    const forbidden = await run(Effect.flip(JobsApi.use((api) => api.create(input))), {
      settings: reader,
    });
    expect(forbidden).toMatchObject({ status: 403, reason: "This key lacks the jobs:add scope" });

    const wrong: Settings = { ...SAVED, apiKey: Redacted.make("hk_nope") };
    const refused = await run(Effect.flip(JobsApi.use((api) => Stream.runDrain(api.events("x")))), {
      settings: wrong,
    });
    expect(refused.status).toBe(401);
  });

  test("asks for settings before there are any", async () => {
    const error = await run(Effect.flip(JobsApi.use((api) => api.list)), { settings: null });
    expect(error.reason).toContain("in the settings first");
  });

  /** {@link JobsApi} over a client with its own `fetch`. */
  const overFetch = (fetcher: typeof fetch) =>
    JobsApi.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          testBrowser().layer,
          Layer.succeed(HoardClient, {
            connect: ({ apiKey }) =>
              treaty<App>("http://hoard.invalid", { ...clientConfig(apiKey), fetcher }),
          }),
        ),
      ),
    );

  test("reports an unreachable server as such, not as its answer", async () => {
    const error = await Effect.runPromise(
      Effect.flip(JobsApi.use((api) => api.list)).pipe(
        Effect.provide(
          overFetch(
            Object.assign(() => Promise.reject(new TypeError("Failed to fetch")), {
              preconnect: fetch.preconnect,
            }),
          ),
        ),
      ),
    );
    expect(error).toMatchObject({ status: 0, reason: "Error: The server can't be reached" });
  });

  test("fails a live stream that closes without an event", async () => {
    // What Elysia sends for a stream that yields nothing.
    const empty = Object.assign(() => Promise.resolve(new Response("", { status: 200 })), {
      preconnect: fetch.preconnect,
    });

    const error = await Effect.runPromise(
      Effect.flip(JobsApi.use((api) => Stream.runDrain(api.events("x")))).pipe(
        Effect.provide(overFetch(empty)),
      ),
    );

    expect(error.reason).toBe("The live connection closed");
  });

  test("gives up on a live stream that stays silent, and aborts it", async () => {
    let aborted = false;
    const silent = Object.assign(
      (_: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
      { preconnect: fetch.preconnect },
    );

    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const api = yield* JobsApi;
        const fiber = yield* Effect.forkChild(Effect.flip(Stream.runDrain(api.events("x"))));
        yield* TestClock.adjust("5 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(Layer.merge(overFetch(silent), TestClock.layer())), Effect.scoped),
    );

    expect(error.reason).toContain("No live events arrived");
    expect(aborted).toBe(true);
  });
});
