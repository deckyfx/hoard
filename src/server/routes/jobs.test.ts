import { treaty } from "@elysiajs/eden";
import { describe, expect, test } from "bun:test";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";

import { FileRefused, type Job, JobNotFound, LIMITS } from "../../domain/Job.ts";
import { LookupBusy } from "../../domain/Resolve.ts";
import { createApp } from "../app.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Jobs } from "../ports/Jobs.ts";
import {
  call,
  type Call,
  fakeTools,
  memoryStorage,
  signIn,
  TEST_KEY,
  TEST_ORIGIN,
  TEST_OTHER_KEY,
  testRuntime,
} from "../testing.ts";
import { fakeLookup, TEST_PAGE } from "../jobs/testKit.testing.ts";

const job: Job = {
  id: "j1",
  url: "https://example.com/a",
  engine: "aria2",
  media: null,
  fileName: null,
  state: "paused",
  tags: [],
  category: "other",
  folder: "",
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "laptop",
  createdByKeyId: 1,
  queuePosition: 1,
};

/** A job that never changes, watched with keys of the real store. */
const paused = () => {
  const state = { released: false };
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      memoryStorage,
      fakeTools(),
      fakeLookup().layer,
      Layer.succeed(Jobs, {
        create: () => Effect.die("unused"),
        get: () => Effect.succeed(job),
        list: Effect.succeed([job]),
        pause: () => Effect.die("unused"),
        resume: () => Effect.die("unused"),
        remove: () => Effect.die("unused"),
        restartRunning: () => Effect.die("unused"),
        move: () => Effect.die("unused"),
        setCategory: () => Effect.die("unused"),
        settingsChanged: Effect.void,
        watch: () =>
          Stream.succeed(job).pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(Effect.sync(() => (state.released = true))),
          ),
      }),
    ),
  );
  /** Deletes `laptop` as the command line does, from outside the routes. */
  const deleteKey = () => runtime.runPromise(ApiKeys.use((keys) => keys.remove("laptop")));
  return { state, deleteKey, app: createApp(runtime, { recheckMillis: 20 }) };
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
        Layer.mergeAll(
          memoryStorage,
          fakeTools(),
          fakeLookup().layer,
          Layer.succeed(Jobs, {
            create: (input) => {
              received.push(input);
              return Effect.succeed(job);
            },
            get: () => Effect.succeed(job),
            list: Effect.succeed([job]),
            pause: () => Effect.die("unused"),
            resume: () => Effect.die("unused"),
            remove: () => Effect.die("unused"),
            restartRunning: () => Effect.die("unused"),
            move: () => Effect.die("unused"),
            setCategory: () => Effect.die("unused"),
            settingsChanged: Effect.void,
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
      expect(received[0]).not.toHaveProperty("category");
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

    test("takes a category, and leaves it out of the job core's hands when nobody names one", async () => {
      const url = "https://example.com/a";
      const chosen = await create({ url, category: "music" });
      expect(await chosen.json()).toMatchObject({ category: "music" });
      expect((await create({ url, category: "x".repeat(65) })).status).toBe(422);
      expect((await create({ url, category: ["music"] })).status).toBe(422);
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

    test("takes a streaming site's engine and choices, and checks their shape", async () => {
      const url = "https://www.youtube.com/watch?v=abc";
      const media = { kind: "audio", maxHeight: null };
      const accepted = await create({ url, engine: "ytdlp", media });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ engine: "ytdlp", media });
      expect(await (await create({ url })).json()).toMatchObject({ engine: "aria2", media: null });

      for (const body of [
        { url, engine: "ffmpeg" },
        { url, engine: "ytdlp", media: { kind: "music", maxHeight: null } },
        { url, engine: "ytdlp", media: { kind: "video", maxHeight: 9000 } },
        { url, engine: "ytdlp", media: { kind: "video", maxHeight: 720.5 } },
        { url, engine: "ytdlp", media: { kind: "video" } },
        // A language is a code, never one of yt-dlp's patterns or options.
        ...["en.*", "-en", "en,de", "live_chat", "", "all", "ALL", "All"].map((lang) => ({
          url,
          engine: "ytdlp",
          media: { kind: "video", maxHeight: null, subtitles: [{ lang, auto: false }] },
        })),
        {
          url,
          engine: "ytdlp",
          media: {
            kind: "video",
            maxHeight: null,
            subtitles: Array.from({ length: 21 }, () => ({ lang: "en", auto: false })),
          },
        },
      ]) {
        expect([body, (await create(body)).status]).toEqual([body, 422]);
      }
      const subtitled = {
        kind: "video",
        maxHeight: 1440,
        subtitles: [
          { lang: "pt-BR", auto: false },
          { lang: "zh-Hans", auto: true },
        ],
      };
      const withSubtitles = await create({ url, engine: "ytdlp", media: subtitled });
      expect(await withSubtitles.json()).toMatchObject({ media: subtitled });
      expect(await (await create({ url, engine: "auto" })).json()).toMatchObject({
        engine: "auto",
        media: null,
      });
      // Options are the server's to choose: anything else in the choices is dropped.
      const extra = await create({ url, engine: "ytdlp", media: { ...media, args: ["--exec"] } });
      expect((await extra.json()).media).toEqual(media);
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

describe("looking an address up", () => {
  const resolve = (app: ReturnType<typeof createApp>, body: object, auth: Partial<Call> = {}) =>
    call(app, "/api/jobs/resolve", { method: "POST", key: TEST_KEY, body, ...auth });

  test("answers what the address is, for a key and for the admin", async () => {
    const app = createApp(testRuntime());
    const page = await resolve(app, { url: "https://www.youtube.com/watch?v=abc" });
    expect(page.status).toBe(200);
    // The page's category, and its site's name.
    expect(await page.json()).toEqual({ ...TEST_PAGE, suggestedTags: ["music", "youtube"] });
    const admin = await resolve(
      app,
      { url: "https://files.example/a.zip" },
      { key: undefined, cookie: await signIn(app), origin: TEST_ORIGIN },
    );
    expect(await admin.json()).toMatchObject({ engine: "aria2" });
  });

  test("needs a caller, checks the body as adding a job does, and passes what reaches the site", async () => {
    const pages = fakeLookup();
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        memoryStorage,
        fakeTools(),
        pages.layer,
        Layer.succeed(Jobs, {
          create: () => Effect.die("unused"),
          get: () => Effect.die("unused"),
          list: Effect.die("unused"),
          pause: () => Effect.die("unused"),
          resume: () => Effect.die("unused"),
          remove: () => Effect.die("unused"),
          restartRunning: () => Effect.die("unused"),
          move: () => Effect.die("unused"),
          setCategory: () => Effect.die("unused"),
          settingsChanged: Effect.void,
          watch: () => Stream.die("unused"),
        }),
      ),
    );
    const app = createApp(runtime);
    const url = "https://a.example/watch?v=1";
    expect((await resolve(app, { url }, { key: undefined })).status).toBe(401);
    for (const body of [
      {},
      { url: "ftp://a.example/x" },
      { url, referer: "a\nb" },
      { url, cookies: [{ name: "sid" }] },
    ]) {
      expect([body, (await resolve(app, body)).status]).toEqual([body, 422]);
    }
    const tooMany = Array.from({ length: 9 }, (_, i) => ({
      domain: "a.example",
      path: "/",
      name: `c${i}`,
      value: "x".repeat(8000),
      secure: false,
      httpOnly: false,
      hostOnly: true,
    }));
    expect((await resolve(app, { url, cookies: tooMany })).status).toBe(400);
    expect(pages.asked).toEqual([]);

    const sid = {
      domain: "a.example",
      path: "/",
      name: "sid",
      value: "s",
      secure: false,
      httpOnly: false,
      hostOnly: true,
    };
    await resolve(app, { url, referer: "https://a.example/", userAgent: "UA", cookies: [sid] });
    expect(pages.asked).toEqual([
      { url, referer: "https://a.example/", userAgent: "UA", cookies: [sid] },
    ]);
    await runtime.dispose();
  });

  test("says why there is no answer, and when it is busy", async () => {
    const app = createApp(testRuntime());
    const failed = await resolve(app, { url: "https://a.example/broken" });
    expect(failed.status).toBe(422);
    expect(await failed.json()).toEqual({
      error: "LookupFailed",
      detail: "HTTP Error 403: Forbidden",
    });

    const busyRuntime = ManagedRuntime.make(
      Layer.mergeAll(
        memoryStorage,
        fakeTools(),
        fakeLookup(() => Effect.fail(new LookupBusy({ limit: 2 }))).layer,
        Layer.succeed(Jobs, {} as Jobs["Service"]),
      ),
    );
    const busy = await resolve(createApp(busyRuntime), { url: "https://a.example/watch" });
    expect(busy.status).toBe(429);
    expect(await busy.json()).toEqual({
      error: "LookupBusy",
      detail: "2 pages are being looked up already; try again shortly",
    });
    await busyRuntime.dispose();
  });

  test("is typed for Eden clients", async () => {
    const client = treaty(createApp(testRuntime()), {
      headers: { authorization: `Bearer ${TEST_KEY}` },
    });
    const { data } = await client.api.jobs.resolve.post({ url: "https://a.example/watch?v=1" });
    expect(data?.suggestedName).toBe(TEST_PAGE.suggestedName);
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

  test("ends when the key is deleted from another process", async () => {
    const { state, app, reader, deleteKey } = await open();
    await deleteKey();
    await drain(reader);
    expect(state.released).toBe(true);
    await app.stop(true);
  });
});

describe("moving a job in the queue", () => {
  test("needs a key or the admin, and answers 404, 409 and 422 for what cannot move", async () => {
    const app = createApp(testRuntime());
    const add = async (name: string) => {
      const body = { url: `https://files.example/${name}` };
      const response = await call(app, "/api/jobs", { method: "POST", key: TEST_KEY, body });
      return ((await response.json()) as { id: string }).id;
    };
    const first = await add("a");
    const second = await add("b");
    const move = (id: string, body: object, key: string | undefined = TEST_KEY) =>
      call(app, `/api/jobs/${id}/move`, { method: "POST", key, body });
    const moved = await move(second, { before: first });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ id: second, queuePosition: 1 });
    const listed = (await (await call(app, "/api/jobs", { key: TEST_KEY })).json()) as Job[];
    expect(listed.find((job) => job.id === first)?.queuePosition).toBe(2);

    expect((await move(second, { before: null }, "hk_wrong")).status).toBe(401);
    expect((await move("gone", { before: null })).status).toBe(404);
    expect((await move(second, { before: "gone" })).status).toBe(404);
    expect((await move(second, {})).status).toBe(422);
    await call(app, `/api/jobs/${second}/pause`, { method: "POST", key: TEST_KEY });
    expect((await move(second, { before: null })).status).toBe(409);
  });
});

describe("removing a job", () => {
  /** Jobs that record each removal; `refuse` makes the file one Hoard may not delete. */
  const removals = (refuse = false) => {
    const calls: Array<{ readonly id: string; readonly deleteFile: boolean }> = [];
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        memoryStorage,
        fakeTools(),
        fakeLookup().layer,
        Layer.succeed(Jobs, {
          create: () => Effect.die("unused"),
          get: () => Effect.succeed(job),
          list: Effect.succeed([job]),
          pause: () => Effect.die("unused"),
          resume: () => Effect.die("unused"),
          remove: (id, { deleteFile }) => {
            if (id !== job.id) return Effect.fail(new JobNotFound({ id }));
            if (refuse) return Effect.fail(new FileRefused({ reason: "The file is a link" }));
            calls.push({ id, deleteFile });
            return Effect.succeed({
              removed: true,
              file: deleteFile ? "deleted" : "kept",
            } as const);
          },
          restartRunning: () => Effect.die("unused"),
          move: () => Effect.die("unused"),
          setCategory: () => Effect.die("unused"),
          settingsChanged: Effect.void,
          watch: () => Stream.succeed(job),
        }),
      ),
    );
    return { calls, app: createApp(runtime) };
  };

  test("any key or the admin may remove, and deleteFile is read from the query", async () => {
    const { calls, app } = removals();
    const byKey = await call(app, "/api/jobs/j1", { method: "DELETE", key: TEST_KEY });
    expect(byKey.status).toBe(200);
    expect(await byKey.json()).toEqual({ removed: true, file: "kept" });
    const byOther = await call(app, "/api/jobs/j1?deleteFile=true", {
      method: "DELETE",
      key: TEST_OTHER_KEY,
    });
    expect(await byOther.json()).toEqual({ removed: true, file: "deleted" });
    const cookie = await signIn(app);
    const byAdmin = await call(app, "/api/jobs/j1?deleteFile=false", {
      method: "DELETE",
      cookie,
      origin: TEST_ORIGIN,
    });
    expect(byAdmin.status).toBe(200);
    expect(calls).toEqual([
      { id: "j1", deleteFile: false },
      { id: "j1", deleteFile: true },
      { id: "j1", deleteFile: false },
    ]);
  });

  test("refuses a signed-in remove from another site, and one without a caller", async () => {
    const { calls, app } = removals();
    const cookie = await signIn(app);
    for (const origin of [undefined, "http://evil.example"]) {
      const response = await call(app, "/api/jobs/j1?deleteFile=true", {
        method: "DELETE",
        cookie,
        ...(origin ? { origin } : {}),
      });
      expect(response.status).toBe(403);
    }
    expect((await call(app, "/api/jobs/j1", { method: "DELETE" })).status).toBe(401);
    expect((await call(app, "/api/jobs/j1", { method: "DELETE", key: "hk_nope" })).status).toBe(
      401,
    );
    expect(calls).toEqual([]);
  });

  test("checks the caller before the query, then refuses another deleteFile value", async () => {
    const { calls, app } = removals();
    const anonymous = await call(app, "/api/jobs/j1?deleteFile=yes", { method: "DELETE" });
    expect(anonymous.status).toBe(401);
    const byKey = await call(app, "/api/jobs/j1?deleteFile=yes", {
      method: "DELETE",
      key: TEST_KEY,
    });
    expect(byKey.status).toBe(422);
    expect(await byKey.json()).toEqual({
      error: "InvalidQuery",
      detail: "deleteFile must be true or false",
    });
    expect(calls).toEqual([]);
  });

  test("answers 404 for no such job and 409 for a file Hoard may not delete", async () => {
    const missing = await call(removals().app, "/api/jobs/nope", {
      method: "DELETE",
      key: TEST_KEY,
    });
    expect(missing.status).toBe(404);
    const refused = await call(removals(true).app, "/api/jobs/j1?deleteFile=true", {
      method: "DELETE",
      key: TEST_KEY,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "FileRefused", detail: "The file is a link" });
  });

  test("is typed for Eden clients", async () => {
    const { app } = removals();
    const api = treaty(app, { headers: { authorization: `Bearer ${TEST_KEY}` } }).api;
    const { data, status } = await api.jobs({ id: "j1" }).delete(undefined, {
      query: { deleteFile: "true" },
    });
    expect(status).toBe(200);
    expect(data).toEqual({ removed: true, file: "deleted" });
  });
});
