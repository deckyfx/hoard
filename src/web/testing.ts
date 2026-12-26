/** The real server app in memory, a cookie jar and fakes, for tests of the dashboard. */
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";

import { treaty } from "@elysiajs/eden";
import { Effect, Layer, ManagedRuntime, Schedule, Stream } from "effect";
import { Router } from "effect/ui";
import { TestMediaQueries } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { ApiClient } from "../client/ApiClient.ts";
import { BUILT_IN_CATEGORIES, detectCategory } from "../domain/Category.ts";
import {
  DEFAULT_MEDIA,
  InvalidJobState,
  type Job,
  JobNotFound,
  type JobState,
  UrlRefused,
} from "../domain/Job.ts";
import type { InstalledPlugin, PluginMarket } from "../domain/Plugin.ts";
import type { ToolList } from "../domain/Tools.ts";
import { type App, createApp } from "../server/app.ts";
import type { LoginLimiter } from "../server/auth/limits.ts";
import { SetupKey } from "../server/auth/setup-key.ts";
import { type Storage, storageContext } from "../server/db/index.ts";
import { migrateDatabase } from "../server/db/migrate.ts";
import { Jobs } from "../server/ports/Jobs.ts";
import { SESSION_COOKIE } from "../server/routes/access.ts";
import {
  fakePlugins,
  fakeTools,
  memoryStorage,
  TEST_ADMIN,
  TEST_ORIGIN,
  TEST_TOOLS,
} from "../server/testing.ts";
import { AppRoute } from "./routes.ts";
import { ServerAddress } from "./setup/services/SetupApi.ts";
import { BatchDeadline } from "./downloads/components/model.ts";
import { Clipboard } from "./shared/CopyButton.ts";
import { type Prefs, Preferences } from "./shell/Preferences.ts";
import { lastPlace, placesAfterMove } from "../domain/queue.ts";
import { fakeLookup } from "../server/jobs/testKit.testing.ts";

/** Ids of the keys every test database holds, in the order they were made. */
export const LAPTOP_KEY_ID = 1;
export const DESKTOP_KEY_ID = 2;

/** A job with plain defaults; `id` and what the test cares about are given. */
export const job = (fields: Partial<Job> & Pick<Job, "id">): Job => ({
  url: `https://files.example.com/${fields.id}.iso`,
  engine: "aria2",
  media: null,
  fileName: null,
  state: "queued",
  // As the server tells it from the name.
  category: detectCategory(BUILT_IN_CATEGORIES, { fileName: fields.fileName ?? null }),
  folder: "",
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-12-20T10:00:00.000Z",
  createdBy: "dashboard",
  createdByKeyId: null,
  queuePosition: 1,
  ...fields,
});

/** One job in each state, newest first, with the creators the rows name. */
export const EVERY_STATE: ReadonlyArray<Job> = [
  job({
    id: "downloading",
    fileName: "ubuntu.iso",
    state: "downloading",
    sizeBytes: 4 * 1024 ** 3,
    doneBytes: 1024 ** 3,
    speedBps: 8 * 1024 ** 2,
    createdBy: "laptop",
    createdByKeyId: LAPTOP_KEY_ID,
    queuePosition: 1,
  }),
  job({ id: "queued", fileName: "queued.zip", createdBy: "laptop", createdByKeyId: LAPTOP_KEY_ID }),
  job({
    id: "paused",
    fileName: "paused.mkv",
    state: "paused",
    sizeBytes: 1000,
    doneBytes: 250,
    createdBy: "desktop",
    createdByKeyId: DESKTOP_KEY_ID,
    queuePosition: 1,
  }),
  job({ id: "done", fileName: "done.pdf", state: "done", sizeBytes: 2048, doneBytes: 2048 }),
  job({
    id: "failed",
    fileName: "failed.bin",
    state: "failed",
    error: "The server answered 404",
    createdBy: null,
  }),
];

/**
 * Jobs over a map, seeded newest first, that move by the server's rules and
 * download nothing. A finished job's file is deleted when asked, unless its id
 * is in `missing`: then it was gone already.
 */
const seededJobs = (seed: ReadonlyArray<Job>, missing: ReadonlySet<string>) =>
  Layer.sync(Jobs, () => {
    // Insertion order is oldest first, as the list's reverse expects.
    const jobs = new Map<string, Job>([...seed].reverse().map((one) => [one.id, one]));
    const get = (id: string) =>
      Effect.suspend(() => {
        const found = jobs.get(id);
        return found ? Effect.succeed(found) : Effect.fail(new JobNotFound({ id }));
      });
    const change = (
      id: string,
      allowed: (state: JobState) => boolean,
      state: JobState,
      queuePosition?: number,
    ) =>
      get(id).pipe(
        Effect.flatMap((found) => {
          if (!allowed(found.state)) {
            return Effect.fail(new InvalidJobState({ id, state: found.state }));
          }
          const next = {
            ...found,
            state,
            speedBps: 0,
            queuePosition: queuePosition ?? found.queuePosition,
          };
          jobs.set(id, next);
          return Effect.succeed(next);
        }),
      );
    const unfinished = (state: JobState) => state !== "done" && state !== "failed";
    return {
      create: (input, creator) =>
        Effect.suspend(() => {
          const host = URL.parse(input.url)?.hostname ?? "";
          if (host === "localhost" || host.startsWith("127.") || host.startsWith("192.168.")) {
            return Effect.fail(new UrlRefused({ reason: `${host} is a private or local address` }));
          }
          const created: Job = job({
            id: crypto.randomUUID(),
            url: input.url,
            engine: input.engine ?? "aria2",
            // As the real service: yt-dlp's default choice, and no choice for aria2.
            media: input.engine === "ytdlp" ? (input.media ?? DEFAULT_MEDIA) : null,
            fileName: input.fileName ?? null,
            ...(input.category === undefined ? {} : { category: input.category }),
            createdAt: new Date().toISOString(),
            ...creator,
            queuePosition: lastPlace([...jobs.values()]),
          });
          jobs.set(created.id, created);
          return Effect.succeed(created);
        }),
      get,
      // Every job was added; a failed one says why.
      log: (id) =>
        Effect.map(get(id), ({ createdAt: at, error }) => [
          { id: 1, at, level: "info" as const, text: "Added to the queue" },
          ...(error === null ? [] : [{ id: 2, at, level: "error" as const, text: error }]),
        ]),
      list: Effect.sync(() => [...jobs.values()].reverse()),
      pause: (id) => change(id, (state) => unfinished(state) && state !== "paused", "paused"),
      resume: (id) =>
        change(id, (state) => state === "paused", "queued", lastPlace([...jobs.values()])),
      move: (id, before) =>
        Effect.gen(function* () {
          const job = yield* get(id);
          if (job.state !== "queued") return yield* new InvalidJobState({ id, state: job.state });
          const target = before === null ? null : yield* get(before);
          for (const place of placesAfterMove([...jobs.values()], id, target)) {
            jobs.set(place.id, { ...(yield* get(place.id)), queuePosition: place.queuePosition });
          }
          return yield* get(id);
        }),
      // As the real service with sorting on: a finished job's file goes along.
      setCategory: (id, category) =>
        Effect.gen(function* () {
          const found = yield* get(id);
          const known = BUILT_IN_CATEGORIES.find((one) => one.id === category);
          const next = {
            ...found,
            category,
            folder: found.state === "done" ? (known?.folder ?? "") : found.folder,
          };
          jobs.set(id, next);
          return next;
        }),
      settingsChanged: Effect.void,
      remove: (id, { deleteFile }) =>
        get(id).pipe(
          Effect.map((found) => {
            jobs.delete(id);
            const file =
              found.state !== "done"
                ? "partial-deleted"
                : !deleteFile
                  ? "kept"
                  : missing.has(id)
                    ? "missing"
                    : "deleted";
            return { removed: true, file } as const;
          }),
        ),
      // Every running download restarts: as many as are downloading.
      restartRunning: (which) =>
        Effect.sync(
          () =>
            [...jobs.values()].filter(
              (one) => one.state === "downloading" && (which === "all" || one.engine === "ytdlp"),
            ).length,
        ),
      watch: (id) => Stream.fromEffect(get(id)),
    };
  });

/** Stores with no admin and no keys, as on a fresh install. */
const emptyStorage: Layer.Layer<Storage> = Layer.effectContext(
  Effect.acquireRelease(
    Effect.sync(() => {
      const sqlite = new Database(":memory:");
      migrateDatabase(sqlite, tmpdir());
      return sqlite;
    }),
    (sqlite) => Effect.sync(() => sqlite.close(true)),
  ).pipe(Effect.map(storageContext)),
);

/** What a test server starts with. */
export interface ServerSetup {
  readonly jobs?: ReadonlyArray<Job>;
  /** Ids of finished jobs whose files are gone already. */
  readonly missingFiles?: ReadonlyArray<string>;
  /** A fresh install: no admin and no keys. */
  readonly fresh?: boolean;
  /** What `GET /api/tools` lists; the four programs from the image, working, unless given. */
  readonly tools?: ToolList;
  /** The installed plugins; one, unless given. */
  readonly plugins?: ReadonlyArray<InstalledPlugin>;
  /** What the plugin market answers differently. */
  readonly market?: Partial<PluginMarket>;
  readonly loginLimiter?: LoginLimiter;
  /** How long a bulk action waits for its answers, in ms; the real 30 s unless a test is in a hurry. */
  readonly batchDeadline?: number;
  /** Where the dashboard starts; given the setup key of a fresh install, a link that holds it. */
  readonly url?: string | ((setupKey: string) => string);
}

/**
 * The real app in memory behind a browser-like fetch: it keeps the session
 * cookie as a browser would, and sends this server's `Origin` with every
 * request that changes something. Its `layer` provides what the entry module
 * does, over `TestHost`.
 */
export const testServer = ({
  jobs = [],
  missingFiles = [],
  fresh = false,
  tools = TEST_TOOLS,
  plugins,
  market,
  loginLimiter,
  url = "/",
  batchDeadline,
}: ServerSetup = {}) => {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      seededJobs(jobs, new Set(missingFiles)),
      fakeTools(tools),
      fakePlugins(plugins, market),
      fakeLookup().layer,
      fresh ? emptyStorage : memoryStorage,
    ),
  );
  // A fresh install has a setup key, kept in memory here: tests read it from `setupKey`.
  const setup = new SetupKey(null);
  const setupKey = fresh ? setup.issue() : "";
  const app = createApp(runtime, { setupKey: setup, ...(loginLimiter ? { loginLimiter } : {}) });
  const state = {
    cookie: null as string | null,
    /** Every request, as `METHOD /path`, with its query when it reached the server. */
    requests: [] as Array<string>,
    /** What was copied. */
    copied: [] as Array<string>,
    /** Every save of the theme and sidebar choices, newest last. */
    prefs: [] as Array<Prefs>,
    /** While set, every request fails as if the server were down. */
    offline: false,
    /** Paths, such as `/api/jobs/queued/pause`, whose requests get no answer. */
    drop: new Set<string>(),
    /** Paths the server fails with this status (such as 500), with no reason given. */
    fail: new Map<string, number>(),
    /** Paths whose answers come this many milliseconds late. */
    slow: new Map<string, number>(),
    /** Paths the server refuses, with the `{ error, detail }` it answers 409 with. */
    refuse: new Map<string, { readonly error: string; readonly detail: string }>(),
  };

  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (state.offline) throw new TypeError("Unable to connect");
    const outgoing = new Request(input, init);
    const path = new URL(outgoing.url).pathname;
    const late = state.slow.get(path);
    if (late !== undefined) await Bun.sleep(late);
    if (state.drop.has(path)) throw new TypeError("The connection was reset");
    const failure = state.fail.get(path);
    if (failure !== undefined) {
      state.requests.push(`${outgoing.method} ${path}`);
      return Response.json(
        { error: "Internal", detail: "The server hit an unexpected error" },
        { status: failure },
      );
    }
    const refusal = state.refuse.get(path);
    if (refusal !== undefined) {
      state.requests.push(`${outgoing.method} ${path}`);
      return Response.json(refusal, { status: 409 });
    }
    const headers = new Headers(outgoing.headers);
    if (state.cookie !== null) headers.set("cookie", state.cookie);
    if (outgoing.method !== "GET" && outgoing.method !== "HEAD") headers.set("origin", TEST_ORIGIN);
    // With its query, such as `?deleteFile=true`: what a removal asked for.
    const { pathname, search } = new URL(outgoing.url);
    state.requests.push(`${outgoing.method} ${pathname}${search}`);
    const response = await app.handle(new Request(outgoing, { headers }));
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) {
      const token = new Bun.CookieMap(setCookie).get(SESSION_COOKIE);
      state.cookie = token ? `${SESSION_COOKIE}=${token}` : null;
    }
    return response;
  };
  const fetcher = Object.assign(send, { preconnect: fetch.preconnect });

  const client = treaty<App>(TEST_ORIGIN, { fetcher, parseDate: false });

  const layer = Layer.mergeAll(
    Layer.succeed(ApiClient, client),
    Layer.succeed(ServerAddress, TEST_ORIGIN),
    Layer.succeed(Clipboard, {
      write: (text) => Effect.sync(() => void state.copied.push(text)),
    }),
    Preferences.layerMemory(state.prefs),
    Router.memory({ routes: AppRoute, url: typeof url === "function" ? url(setupKey) : url }),
    TestMediaQueries.layer,
    batchDeadline === undefined ? Layer.empty : Layer.succeed(BatchDeadline, batchDeadline),
  ).pipe(Layer.provideMerge(TestHost.layer()));

  /** Signs in as the test admin before the dashboard mounts. */
  const signIn = async (): Promise<void> => {
    const response = await send(`${TEST_ORIGIN}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(TEST_ADMIN),
    });
    if (response.status !== 200) throw new Error(`Sign-in refused: ${response.status}`);
  };

  /** Pauses or resumes a job, as another tab would. */
  const controlJob = async (id: string, action: "pause" | "resume"): Promise<void> => {
    const response = await send(`${TEST_ORIGIN}/api/jobs/${id}/${action}`, { method: "POST" });
    if (response.status !== 200) throw new Error(`The ${action} was refused: ${response.status}`);
  };

  /** Deletes a key, as another tab would. */
  const deleteKey = async (name: string): Promise<void> => {
    const response = await send(`${TEST_ORIGIN}/api/keys/${name}`, { method: "DELETE" });
    if (response.status !== 200) throw new Error(`Delete refused: ${response.status}`);
  };

  /** Sets the speed limit, as another tab would. */
  const setLimit = async (bytes: number | null): Promise<void> => {
    const response = await send(`${TEST_ORIGIN}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ downloadSpeedLimit: bytes }),
    });
    if (response.status !== 200) throw new Error(`Settings refused: ${response.status}`);
  };

  /** Creates a key, as the command line or another tab would; ids go on from the last one made. */
  const createKey = async (name: string): Promise<void> => {
    const response = await send(`${TEST_ORIGIN}/api/keys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (response.status !== 200) throw new Error(`Key creation refused: ${response.status}`);
  };

  /** Ends the session on the server only, as an expiry would; the page still holds its cookie. */
  const expireSession = async (): Promise<void> => {
    const cookie = state.cookie;
    await send(`${TEST_ORIGIN}/api/logout`, { method: "POST" });
    state.cookie = cookie;
  };

  return {
    app,
    runtime,
    state,
    layer,
    signIn,
    controlJob,
    deleteKey,
    setLimit,
    createKey,
    expireSession,
    setupKey,
    requests: state.requests,
  };
};

/**
 * Retries a check until it passes, for up to five seconds. The server's
 * answers arrive outside the app, after a step has settled: argon2 runs on
 * its own thread, and polls run on the real clock.
 */
export const eventually = <E, R>(check: Effect.Effect<void, E, R>): Effect.Effect<void, E, R> =>
  // A failed expectation throws, so it arrives as a defect; the last one is kept.
  Effect.sandbox(check).pipe(
    Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 200 }),
    Effect.catch(Effect.failCause),
  );
