import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";

import {
  DEFAULT_MEDIA,
  InvalidJobState,
  type Job,
  JobNotFound,
  type JobState,
} from "../domain/Job.ts";
import type { ToolList } from "../domain/Tools.ts";
import { hashSecret } from "./auth/secret.ts";
import { type Storage, storageContext } from "./db/index.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { admins, apiKeys } from "./db/schema.ts";
import { fakeLookup } from "./jobs/testKit.testing.ts";
import { Jobs } from "./ports/Jobs.ts";
import type { PageLookup } from "./ports/PageLookup.ts";
import { Tools } from "./ports/Tools.ts";
import { SESSION_COOKIE } from "./routes/access.ts";

/** A key every test database holds, named `laptop`. */
export const TEST_KEY = "hk_test_laptop";

/** A second key every test database holds, named `desktop`. */
export const TEST_OTHER_KEY = "hk_test_desktop";

/** The admin every test database holds. */
export const TEST_ADMIN = { username: "owner", password: "correct horse battery" } as const;

/** Where test requests go, and the `Origin` a page of that server sends. */
export const TEST_ORIGIN = "http://localhost";

/** Hashed once per test process: argon2id is slow on purpose. */
let adminHash: string | undefined;

/** A migrated in-memory database with {@link TEST_KEY}, {@link TEST_OTHER_KEY} and {@link TEST_ADMIN}. */
export const memoryDatabase = (): Database => {
  const sqlite = new Database(":memory:");
  migrateDatabase(sqlite, tmpdir());
  const db = drizzle(sqlite);
  const createdAt = "2026-01-01T00:00:00.000Z";
  db.insert(apiKeys)
    .values([
      { name: "laptop", hash: hashSecret(TEST_KEY), createdAt },
      { name: "desktop", hash: hashSecret(TEST_OTHER_KEY), createdAt },
    ])
    .run();
  adminHash ??= Bun.password.hashSync(TEST_ADMIN.password, { algorithm: "argon2id" });
  db.insert(admins)
    .values({
      username: TEST_ADMIN.username,
      passwordHash: adminHash,
      createdAt,
      updatedAt: createdAt,
    })
    .run();
  return sqlite;
};

/**
 * The real stores over {@link memoryDatabase}, closed with the Layer. Each
 * runtime that builds it gets a database of its own.
 */
export const memoryStorage: Layer.Layer<Storage> = Layer.effectContext(
  Effect.acquireRelease(Effect.sync(memoryDatabase), (sqlite) =>
    Effect.sync(() => sqlite.close(true)),
  ).pipe(Effect.map(storageContext)),
);

/**
 * What {@link fakeTools} lists unless given others: the four programs as the
 * image has them, working, with the image's releases for all but aria2.
 */
export const TEST_TOOLS: ToolList = [
  {
    id: "aria2",
    name: "aria2",
    role: "Direct downloads & torrents",
    version: "1.37.0",
    status: "ok",
    reason: null,
    source: "image",
    release: null,
    updatable: false,
  },
  {
    id: "ytdlp",
    name: "yt-dlp",
    role: "Streaming sites",
    version: "2026.12.22.232701",
    status: "ok",
    reason: null,
    source: "image",
    release: { tag: "2026.12.22.232701", publishedAt: "2026-12-22T23:34:13Z" },
    updatable: false,
  },
  {
    id: "ffmpeg",
    name: "ffmpeg",
    role: "Audio & video tools",
    version: "N-130592-g2f9b44c128-20261223",
    status: "ok",
    reason: null,
    source: "image",
    release: { tag: "autobuild-2026-12-23-12-40", publishedAt: "2026-12-23T12:41:08Z" },
    updatable: false,
  },
  {
    id: "quickjs",
    name: "QuickJS-NG",
    role: "EJS engine",
    version: "0.19.0",
    status: "ok",
    reason: null,
    source: "image",
    release: { tag: "v0.19.0", publishedAt: "2026-12-23T22:59:14Z" },
    updatable: false,
  },
];

/**
 * {@link Tools} that lists `tools` and runs nothing.
 *
 * @param tools - What `GET /api/tools` answers; {@link TEST_TOOLS} unless given.
 */
export const fakeTools = (tools: ToolList = TEST_TOOLS): Layer.Layer<Tools> =>
  Layer.succeed(Tools, { list: Effect.succeed(tools) });

/** In-memory jobs that never download anything. */
const fakeJobs = Layer.sync(Jobs, () => {
  const jobs = new Map<string, Job>();
  const get = (id: string) =>
    Effect.suspend(() => {
      const job = jobs.get(id);
      return job ? Effect.succeed(job) : Effect.fail(new JobNotFound({ id }));
    });
  /** Moves a job to `state` when it is in one of `from`. */
  const move = (id: string, from: ReadonlyArray<JobState>, state: JobState) =>
    get(id).pipe(
      Effect.flatMap((job) => {
        if (!from.includes(job.state)) {
          return Effect.fail(new InvalidJobState({ id, state: job.state }));
        }
        const next = { ...job, state };
        jobs.set(id, next);
        return Effect.succeed(next);
      }),
    );

  return {
    create: (input, creator) =>
      Effect.sync(() => {
        const job: Job = {
          id: crypto.randomUUID(),
          url: input.url,
          engine: input.engine ?? "aria2",
          media: input.engine === "ytdlp" ? (input.media ?? DEFAULT_MEDIA) : null,
          fileName: input.fileName ?? null,
          state: "queued",
          tags: input.tags,
          sizeBytes: null,
          doneBytes: 0,
          speedBps: 0,
          error: null,
          createdAt: new Date().toISOString(),
          ...creator,
        };
        jobs.set(job.id, job);
        return job;
      }),
    get,
    list: Effect.sync(() => [...jobs.values()].reverse()),
    pause: (id) => move(id, ["queued", "downloading"], "paused"),
    resume: (id) => move(id, ["paused"], "queued"),
    // Files are not modelled: a finished job's file is "deleted" whenever asked.
    remove: (id, { deleteFile }) =>
      get(id).pipe(
        Effect.map((job) => {
          jobs.delete(id);
          const file = job.state !== "done" ? "partial-deleted" : deleteFile ? "deleted" : "kept";
          return { removed: true, file } as const;
        }),
      ),
    // Restarting leaves a running job running, so only the count changes.
    restartRunning: Effect.sync(
      () => [...jobs.values()].filter((job) => job.state === "downloading").length,
    ),
    // Emits the current job and ends.
    watch: (id) => Stream.fromEffect(get(id)),
  };
});

/**
 * A runtime over fake jobs, a fake lookup (see `fakeLookup`), fake tools and
 * the real stores, for tests of the routes and their clients.
 *
 * @param storage - The stores; {@link memoryStorage} unless given.
 * @param tools - What `GET /api/tools` lists; {@link TEST_TOOLS} unless given.
 * @param lookup - The format lookup; `fakeLookup` unless given.
 */
export const testRuntime = (
  storage: Layer.Layer<Storage> = memoryStorage,
  tools: ToolList = TEST_TOOLS,
  lookup: Layer.Layer<PageLookup> = fakeLookup().layer,
) => ManagedRuntime.make(Layer.mergeAll(fakeJobs, lookup, fakeTools(tools), storage));

/** Something that answers requests, such as the app. */
interface Handler {
  handle(request: Request): Promise<Response>;
}

/** What a test request carries. */
export interface Call {
  readonly method?: string;
  /** Sent as `Authorization: Bearer …`. */
  readonly key?: string;
  /** The whole `Cookie` header, as {@link signIn} returns it. */
  readonly cookie?: string;
  readonly origin?: string;
  /** Sent as JSON. */
  readonly body?: object;
  readonly headers?: Readonly<Record<string, string>>;
  /** Scheme and host; {@link TEST_ORIGIN} unless given. */
  readonly url?: string;
}

/** Sends one request to `app` in memory. */
export const call = (app: Handler, path: string, options: Call = {}): Promise<Response> => {
  const headers: Record<string, string> = { ...options.headers };
  if (options.key) headers["authorization"] = `Bearer ${options.key}`;
  if (options.cookie) headers["cookie"] = options.cookie;
  if (options.origin) headers["origin"] = options.origin;
  if (options.body) headers["content-type"] = "application/json";
  return app.handle(
    new Request(`${options.url ?? TEST_ORIGIN}${path}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    }),
  );
};

/**
 * Signs in as {@link TEST_ADMIN}, or as `credentials`, the way the dashboard
 * does.
 *
 * @returns The `Cookie` header to send with later requests.
 * @throws When the sign-in is refused.
 */
export const signIn = async (
  app: Handler,
  credentials: { readonly username: string; readonly password: string } = TEST_ADMIN,
): Promise<string> => {
  const response = await call(app, "/api/login", {
    method: "POST",
    origin: TEST_ORIGIN,
    body: credentials,
  });
  if (response.status !== 200) throw new Error(`Sign-in refused: ${response.status}`);
  const token = new Bun.CookieMap(response.headers.get("set-cookie") ?? "").get(SESSION_COOKIE);
  if (!token) throw new Error("Sign-in set no cookie");
  return `${SESSION_COOKIE}=${token}`;
};

/**
 * What `console.error` calls printed, as text. Uses `Bun.inspect`, which shows an
 * `Error`'s message, stack and cause; `JSON.stringify` drops them, so a secret in an
 * error object would pass a "not logged" check unseen.
 */
export const logText = (calls: ReadonlyArray<ReadonlyArray<unknown>>): string =>
  calls.map((args) => args.map((arg) => Bun.inspect(arg)).join(" ")).join("\n");
