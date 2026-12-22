import { describe, expect, test } from "bun:test";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";

import { type Job, LIMITS } from "../../domain/Job.ts";
import { createApp } from "../app.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Jobs } from "../ports/Jobs.ts";
import { memoryStorage, TEST_KEY, TEST_OTHER_KEY, testRuntime } from "../testing.ts";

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
  createdBy: "laptop",
  createdByKeyId: 1,
};

/** A job that never changes, watched with keys of the real store. */
const paused = () => {
  const state = { released: false };
  const runtime = ManagedRuntime.make(
    Layer.merge(
      memoryStorage,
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
  /** Revokes `laptop` as the command line does, from outside the routes. */
  const revoke = () => runtime.runPromise(ApiKeys.use((keys) => keys.revoke("laptop")));
  return { state, revoke, app: createApp(runtime, { recheckMillis: 20 }) };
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
            authorization: `Bearer ${TEST_KEY}`,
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

  describe("a job needs only its url", () => {
    const create = (body: object) =>
      createApp(testRuntime()).handle(
        new Request("http://localhost/api/jobs", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${TEST_KEY}` },
          body: JSON.stringify(body),
        }),
      );
    const cookie = {
      domain: "example.com",
      path: "/",
      name: "sid",
      value: "1",
      secure: false,
      httpOnly: false,
      hostOnly: true,
    };

    test("adds a job from the url alone, with no tags", async () => {
      const response = await create({ url: "https://example.com/a" });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ url: "https://example.com/a", tags: [] });
    });

    test("hands Jobs.create empty lists, not missing ones, and leaves given lists alone", async () => {
      const received: unknown[] = [];
      const runtime = ManagedRuntime.make(
        Layer.merge(
          memoryStorage,
          Layer.succeed(Jobs, {
            create: (input) => {
              received.push(input);
              return Effect.succeed(job);
            },
            get: () => Effect.succeed(job),
            list: Effect.succeed([job]),
            pause: () => Effect.die("unused"),
            resume: () => Effect.die("unused"),
            cancel: () => Effect.die("unused"),
            watch: () => Stream.succeed(job),
          }),
        ),
      );
      const send = (body: object) =>
        createApp(runtime).handle(
          new Request("http://localhost/api/jobs", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${TEST_KEY}` },
            body: JSON.stringify(body),
          }),
        );
      try {
        expect((await send({ url: "https://example.com/a" })).status).toBe(200);
        expect(
          (await send({ url: "https://example.com/a", tags: ["iso"], cookies: [cookie] })).status,
        ).toBe(200);
      } finally {
        await runtime.dispose();
      }
      expect(received[0]).toMatchObject({ url: "https://example.com/a", tags: [], cookies: [] });
      expect(received[1]).toMatchObject({ tags: ["iso"], cookies: [cookie] });
    });

    test("still takes tags and cookies when they are sent", async () => {
      const response = await create({
        url: "https://example.com/a",
        tags: ["iso"],
        cookies: [cookie],
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ tags: ["iso"] });
    });

    test("still checks the tags and the cookies it is given", async () => {
      const url = "https://example.com/a";
      expect((await create({ url, tags: ["x".repeat(65)] })).status).toBe(422);
      expect((await create({ url, tags: "iso" })).status).toBe(422);
      expect((await create({ url, tags: Array(33).fill("t") })).status).toBe(422);
      expect((await create({ url, cookies: [{ ...cookie, name: "a\nb" }] })).status).toBe(422);
      expect((await create({ url, cookies: [{ name: "sid" }] })).status).toBe(422);
      expect((await create({ url, cookies: Array(501).fill(cookie) })).status).toBe(422);
    });

    test("applies the cookie size limit when tags are left out", async () => {
      const big = Array.from({ length: 9 }, (_, i) => ({
        ...cookie,
        name: `c${i}`,
        value: "x".repeat(8000),
      }));
      expect((await create({ url: "https://example.com/a", cookies: big })).status).toBe(400);
    });
  });

  test("refuses long tags", async () => {
    const response = await createApp(testRuntime()).handle(
      new Request("http://localhost/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${TEST_KEY}` },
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
        headers: { authorization: `Bearer ${TEST_KEY}` },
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
        headers: { authorization: `Bearer ${TEST_KEY}` },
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

  test("tells a proxy not to buffer the stream", async () => {
    const { app } = paused();
    const response = await app.handle(
      new Request("http://localhost/api/jobs/j1/events", {
        headers: { authorization: `Bearer ${TEST_KEY}` },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toStartWith("text/event-stream");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    await response.body!.cancel();
  });

  test("limits how many streams one key holds, and frees them on close", async () => {
    const { app } = paused();
    const watch = () =>
      app.handle(
        new Request("http://localhost/api/jobs/j1/events", {
          headers: { authorization: `Bearer ${TEST_KEY}` },
        }),
      );
    const readers = [];
    for (let i = 0; i < LIMITS.streamsPerCaller; i += 1) {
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

  test("counts each key's streams apart", async () => {
    const { app } = paused();
    const watch = (secret: string) =>
      app.handle(
        new Request("http://localhost/api/jobs/j1/events", {
          headers: { authorization: `Bearer ${secret}` },
        }),
      );
    const readers = [];
    for (let i = 0; i < LIMITS.streamsPerCaller; i += 1) {
      const reader = (await watch(TEST_KEY)).body!.getReader();
      await reader.read();
      readers.push(reader);
    }
    const replacement = await watch(TEST_OTHER_KEY);
    expect(replacement.status).toBe(200);

    await replacement.body!.cancel();
    await Promise.all(readers.map((reader) => reader.cancel()));
  });

  test("frees the slot of a client that left before its stream was set up", async () => {
    const { app } = paused();
    const gone = () =>
      app.handle(
        new Request("http://localhost/api/jobs/j1/events", {
          headers: { authorization: `Bearer ${TEST_KEY}` },
          signal: AbortSignal.abort(),
        }),
      );
    // Nobody reads these responses, so only the route can free their slots.
    for (let i = 0; i < LIMITS.streamsPerCaller; i += 1) await gone();
    expect((await gone()).status).toBe(200);
  });

  test("ends when the key is revoked from another process", async () => {
    const { state, app, reader, revoke } = await open();
    await revoke();
    await drain(reader);
    expect(state.released).toBe(true);
    await app.stop(true);
  });
});
