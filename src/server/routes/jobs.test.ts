import { describe, expect, test } from "bun:test";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";

import { type ApiKeyInfo, Unauthorized } from "../../domain/ApiKey.ts";
import { type Job, LIMITS } from "../../domain/Job.ts";
import { createApp } from "../app.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Jobs } from "../ports/Jobs.ts";
import { TEST_ADMIN_KEY, testRuntime } from "../testing.ts";

const job: Job = {
  id: "j1",
  url: "https://example.com/a",
  fileName: null,
  state: "paused",
  tags: [],
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const info: ApiKeyInfo = {
  name: "k",
  scopes: ["admin"],
  createdAt: job.createdAt,
  revokedAt: null,
};

/** A job that never changes, watched with a revocable key. */
const paused = () => {
  const state = { revoked: false, released: false };
  const runtime = ManagedRuntime.make(
    Layer.merge(
      Layer.succeed(ApiKeys, {
        authenticate: () =>
          state.revoked ? Effect.fail(new Unauthorized()) : Effect.succeed(info),
        create: () => Effect.die("unused"),
        list: Effect.succeed([]),
        revoke: () => Effect.succeed(false),
      }),
      Layer.succeed(Jobs, {
        create: () => Effect.die("unused"),
        get: () => Effect.succeed(job),
        list: Effect.succeed([job]),
        pause: () => Effect.die("unused"),
        resume: () => Effect.die("unused"),
        cancel: () => Effect.die("unused"),
        watch: () =>
          Stream.succeed(job).pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(Effect.sync(() => (state.released = true))),
          ),
      }),
    ),
  );
  return { state, app: createApp(runtime, { keyRecheckMillis: 20 }) };
};

/** Reads a response body until the server ends it. */
const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> => {
  while (!(await reader.read()).done) continue;
};

describe("request limits", () => {
  test("refuses a POST without a key before looking at its body", async () => {
    const response = await createApp(testRuntime()).handle(
      new Request("http://localhost/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"nonsense":true}',
      }),
    );
    expect(response.status).toBe(401);
  });

  test("refuses more cookie data than the limit, counted over all cookies", async () => {
    const post = (count: number) =>
      createApp(testRuntime()).handle(
        new Request("http://localhost/api/jobs", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${TEST_ADMIN_KEY}`,
          },
          body: JSON.stringify({
            url: "https://example.com/a",
            tags: [],
            cookies: Array.from({ length: count }, (_, i) => ({
              domain: "example.com",
              path: "/",
              name: `c${i}`,
              value: "x".repeat(8000),
              secure: false,
              httpOnly: false,
              hostOnly: true,
            })),
          }),
        }),
      );
    expect((await post(8)).status).toBe(200);
    expect((await post(9)).status).toBe(400);
  });

  test("refuses long tags", async () => {
    const response = await createApp(testRuntime()).handle(
      new Request("http://localhost/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_KEY}` },
        body: JSON.stringify({ url: "https://example.com/a", tags: ["x".repeat(65)], cookies: [] }),
      }),
    );
    expect(response.status).toBe(422);
  });
});

describe("event stream", () => {
  /** Opens the stream over a real socket, where disconnects are visible. */
  const open = async (signal?: AbortSignal) => {
    const fixture = paused();
    fixture.app.listen({ hostname: "127.0.0.1", port: 0 });
    const response = await fetch(
      `http://127.0.0.1:${fixture.app.server?.port}/api/jobs/j1/events`,
      {
        headers: { authorization: "Bearer hk_any" },
        ...(signal ? { signal } : {}),
      },
    );
    const reader = response.body!.getReader();
    await reader.read();
    return { ...fixture, reader };
  };

  test("lets go of the job when the client disconnects", async () => {
    const client = new AbortController();
    const { state, app } = await open(client.signal);
    client.abort();
    for (let i = 0; i < 100 && !state.released; i += 1) await Bun.sleep(10);
    expect(state.released).toBe(true);
    await app.stop(true);
  });

  test("lets go of the job when an in-memory caller cancels the body", async () => {
    const { state, app } = paused();
    const response = await app.handle(
      new Request("http://localhost/api/jobs/j1/events", {
        headers: { authorization: "Bearer hk_any" },
      }),
    );
    const reader = response.body!.getReader();
    await reader.read();
    // A read is left pending, as an idle stream's reader would be.
    void reader.read().catch(() => {});
    await reader.cancel();
    for (let i = 0; i < 100 && !state.released; i += 1) await Bun.sleep(10);
    expect(state.released).toBe(true);
  });

  test("limits how many streams one key holds, and frees them on close", async () => {
    const { app } = paused();
    const watch = () =>
      app.handle(
        new Request("http://localhost/api/jobs/j1/events", {
          headers: { authorization: "Bearer hk_any" },
        }),
      );
    const readers = [];
    for (let i = 0; i < LIMITS.streamsPerKey; i += 1) {
      const reader = (await watch()).body!.getReader();
      await reader.read();
      readers.push(reader);
    }
    expect((await watch()).status).toBe(429);

    await readers.pop()?.cancel();
    await Bun.sleep(50);
    const freed = await watch();
    expect(freed.status).toBe(200);
    await freed.body!.cancel();
    await Promise.all(readers.map((reader) => reader.cancel()));
  });

  test("counts a replacement key's streams apart from the old key's", async () => {
    const { app } = paused();
    // Both secrets resolve to the same key name, as after a rotation.
    const watch = (secret: string) =>
      app.handle(
        new Request("http://localhost/api/jobs/j1/events", {
          headers: { authorization: `Bearer ${secret}` },
        }),
      );
    const readers = [];
    for (let i = 0; i < LIMITS.streamsPerKey; i += 1) {
      const reader = (await watch("hk_old")).body!.getReader();
      await reader.read();
      readers.push(reader);
    }
    const replacement = await watch("hk_new");
    expect(replacement.status).toBe(200);

    await replacement.body!.cancel();
    await Promise.all(readers.map((reader) => reader.cancel()));
  });

  test("frees the slot of a client that left before its stream was set up", async () => {
    const { app } = paused();
    const gone = () =>
      app.handle(
        new Request("http://localhost/api/jobs/j1/events", {
          headers: { authorization: `Bearer ${TEST_ADMIN_KEY}` },
          signal: AbortSignal.abort(),
        }),
      );
    // Nobody reads these responses, so only the route can free their slots.
    for (let i = 0; i < LIMITS.streamsPerKey; i += 1) await gone();
    expect((await gone()).status).toBe(200);
  });

  test("ends when the key is revoked", async () => {
    const { state, app, reader } = await open();
    state.revoked = true;
    await drain(reader);
    expect(state.released).toBe(true);
    await app.stop(true);
  });
});
