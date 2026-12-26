import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";

import {
  DEFAULT_MEDIA,
  InvalidJobState,
  isRunning,
  type Job,
  JobNotFound,
  type JobState,
} from "../domain/Job.ts";
import {
  type InstalledPlugin,
  type MarketPlugin,
  matchesHost,
  type PluginMarket,
  PluginNotFound,
  type PluginPreview,
  PluginRefused,
} from "../domain/Plugin.ts";
import {
  EjsEngineUnavailable,
  type EjsEngine,
  type ToolId,
  type ToolInfo,
  type ToolLatest,
  type ToolList,
  ToolNotUpdatable,
  TOOL_ENV_VARS,
} from "../domain/Tools.ts";
import { hashSecret } from "./auth/secret.ts";
import { type Storage, storageContext } from "./db/index.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { admins, apiKeys } from "./db/schema.ts";
import { lastPlace, placesAfterMove } from "../domain/queue.ts";
import { fakeLookup } from "./jobs/testKit.testing.ts";
import { Jobs } from "./ports/Jobs.ts";
import type { PageLookup } from "./ports/PageLookup.ts";
import { Plugins } from "./ports/Plugins.ts";
import { Tools } from "./ports/Tools.ts";
import { readAddress } from "./plugins/release.ts";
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
    onDemand: false,
    installed: true,
    updatedAt: null,
    unusedUpdate: null,
    latest: null,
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
    updatable: true,
    onDemand: false,
    installed: true,
    updatedAt: null,
    unusedUpdate: null,
    latest: null,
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
    updatable: true,
    onDemand: false,
    installed: true,
    updatedAt: null,
    unusedUpdate: null,
    latest: null,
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
    updatable: true,
    onDemand: false,
    installed: true,
    updatedAt: null,
    unusedUpdate: null,
    latest: null,
  },
  {
    id: "deno",
    name: "Deno",
    role: "EJS engine, fallback",
    version: null,
    status: "missing",
    reason: "Not installed. Install it from this page to use it.",
    source: "data",
    release: null,
    updatable: true,
    onDemand: true,
    installed: false,
    updatedAt: null,
    unusedUpdate: null,
    latest: null,
  },
];

/** What {@link fakeTools} finds on "GitHub" for each program it updates. */
export const TEST_LATEST: Readonly<Record<ToolId, ToolLatest>> = {
  aria2: {
    version: "1.37.0",
    publishedAt: "2026-01-01T00:00:00Z",
    checkedAt: "2026-12-24T10:00:00Z",
  },
  ytdlp: {
    version: "2026.12.24.000101",
    publishedAt: "2026-12-24T00:05:00Z",
    checkedAt: "2026-12-24T10:00:00Z",
  },
  ffmpeg: {
    version: "N-130600-gabcdef0123",
    publishedAt: "2026-12-24T12:41:00Z",
    checkedAt: "2026-12-24T10:00:00Z",
  },
  quickjs: {
    version: "0.20.0",
    publishedAt: "2026-12-24T09:00:00Z",
    checkedAt: "2026-12-24T10:00:00Z",
  },
  deno: {
    version: "2.9.10",
    publishedAt: "2026-12-22T15:00:04Z",
    checkedAt: "2026-12-24T10:00:00Z",
  },
};

/** The release tag {@link fakeTools} installs for each program's {@link TEST_LATEST}. */
const testTag = (id: ToolId, version: string): string =>
  id === "ffmpeg" ? "autobuild-2026-12-24-12-40" : id === "ytdlp" ? version : `v${version}`;

/**
 * {@link Tools} over `tools` in memory that runs nothing and asks no one: a
 * check finds {@link TEST_LATEST}, an update makes it the copy in use (source
 * `data`), and removing it brings back the image's copy as first listed (Deno
 * not installed). Each change shows in later lists.
 *
 * @param tools - What `GET /api/tools` answers first; {@link TEST_TOOLS} unless given.
 */
export const fakeTools = (tools: ToolList = TEST_TOOLS): Layer.Layer<Tools> =>
  Layer.sync(Tools, () => {
    const now = new Map<ToolId, ToolInfo>(tools.map((tool) => [tool.id, tool]));
    let engine: EjsEngine = "quickjs";
    const updatable = (id: ToolId) =>
      Effect.suspend(() => {
        const tool = now.get(id);
        if (tool === undefined || !tool.updatable) {
          return Effect.fail(
            new ToolNotUpdatable({
              id,
              reason:
                tool?.source === "env"
                  ? `${tool.name} is set by ${TOOL_ENV_VARS[id]}; Hoard does not update it.`
                  : `${tool?.name ?? id} is updated with the Hoard image.`,
            }),
          );
        }
        return Effect.succeed(tool);
      });
    const store = (tool: ToolInfo) =>
      Effect.sync(() => {
        now.set(tool.id, tool);
        return tool;
      });
    return {
      list: Effect.sync(() => tools.map((tool) => now.get(tool.id) ?? tool)),
      check: (id) =>
        updatable(id).pipe(Effect.flatMap((tool) => store({ ...tool, latest: TEST_LATEST[id] }))),
      update: (id) =>
        updatable(id).pipe(
          Effect.flatMap((tool) => {
            const latest = TEST_LATEST[id];
            return store({
              ...tool,
              version: latest.version,
              status: "ok",
              reason: null,
              source: "data",
              installed: true,
              release: { tag: testTag(id, latest.version), publishedAt: latest.publishedAt },
              updatedAt: "2026-12-24T10:01:00Z",
              unusedUpdate: null,
              latest,
            });
          }),
        ),
      removeUpdate: (id) =>
        updatable(id).pipe(
          Effect.flatMap((tool) => {
            const first = tools.find((listed) => listed.id === id) ?? tool;
            if (id === "deno") engine = "quickjs";
            return store({ ...first, latest: tool.latest });
          }),
        ),
      ejs: Effect.sync(() => ({ engine })),
      setEjs: (next) =>
        Effect.suspend(() => {
          if (next === "deno" && now.get("deno")?.status !== "ok") {
            return Effect.fail(new EjsEngineUnavailable({ engine: next }));
          }
          engine = next;
          return Effect.succeed({ engine });
        }),
    };
  });

/** A plugin that is installed in tests, for `player.example`. */
export const TEST_PLUGIN: InstalledPlugin = {
  id: "player",
  name: "Example player",
  version: "1.0.0",
  description: "Finds the video of the example player.",
  match: ["player.example", "*.player.example"],
  source: "hoard-test/plugin-player",
  installedAt: "2026-12-26T10:00:00.000Z",
  enabled: true,
  previousVersion: null,
};

/** A plugin of the test market that is not installed, for `clips.example`. */
export const TEST_MARKET_PLUGIN: MarketPlugin = {
  id: "clips",
  source: "hoard-test/plugin-clips",
  name: "Example clips",
  description: "Finds the clips of the example site.",
};

/** What {@link fakePlugins} finds on "GitHub": a newer player, and the clips. */
const TEST_RELEASES: ReadonlyArray<
  Omit<PluginPreview, "installed" | "added" | "latest" | "tag" | "digest">
> = [
  {
    source: "hoard-test/plugin-player",
    id: "player",
    name: "Example player",
    version: "1.1.0",
    description: "Finds the video of the example player.",
    match: ["player.example", "*.player.example", "player-two.example"],
  },
  {
    source: TEST_MARKET_PLUGIN.source,
    id: "clips",
    name: "Example clips",
    version: "0.3.0",
    description: TEST_MARKET_PLUGIN.description,
    match: ["clips.example"],
  },
];

/**
 * {@link Plugins} in memory that runs nothing and asks no one: "GitHub" has
 * a newer {@link TEST_PLUGIN} and {@link TEST_MARKET_PLUGIN}.
 */
export const fakePlugins = (
  first: ReadonlyArray<InstalledPlugin> = [TEST_PLUGIN],
  market: Partial<PluginMarket> = {},
): Layer.Layer<Plugins> =>
  Layer.sync(Plugins, () => {
    const now = new Map(first.map((plugin) => [plugin.id, plugin]));
    const before = new Map<string, InstalledPlugin>();
    const find = (id: string) =>
      Effect.suspend(() => {
        const plugin = now.get(id);
        return plugin ? Effect.succeed(plugin) : Effect.fail(new PluginNotFound({ id }));
      });
    const store = (plugin: InstalledPlugin) => {
      now.set(plugin.id, plugin);
      return plugin;
    };
    const releaseOf = (address: string) =>
      Effect.suspend(() => {
        const source = readAddress(address)?.source;
        const found = TEST_RELEASES.find((release) => release.source === source);
        return found
          ? Effect.succeed(found)
          : Effect.fail(new PluginRefused({ reason: "No plugin found there." }));
      });
    return {
      list: Effect.sync(() => [...now.values()]),
      sites: Effect.sync(() => ({
        match: [...now.values()].filter(({ enabled }) => enabled).flatMap(({ match }) => match),
      })),
      market: () =>
        Effect.sync(() => ({
          plugins: [
            {
              id: TEST_PLUGIN.id,
              source: "hoard-test/plugin-player",
              name: TEST_PLUGIN.name,
              description: "Finds the video of the example player.",
            },
            TEST_MARKET_PLUGIN,
          ],
          current: true,
          ...market,
        })),
      claim: (url) => {
        const host = new URL(url).hostname;
        const plugin = [...now.values()].find((one) => one.enabled && matchesHost(one.match, host));
        return plugin === undefined
          ? null
          : { id: plugin.id, name: plugin.name, script: "/nowhere/plugin.js" };
      },
      preview: (address) =>
        Effect.map(releaseOf(address), (found) => {
          const installed = now.get(found.id);
          return {
            ...found,
            tag: `v${found.version}`,
            latest: true,
            digest: `digest of ${found.version}`,
            installed: installed?.version ?? null,
            added: found.match.filter((host) => installed?.match.includes(host) !== true),
          };
        }),
      install: (source, _tag, digest) =>
        Effect.gen(function* () {
          const found = yield* releaseOf(source);
          if (digest !== `digest of ${found.version}`) {
            return yield* new PluginRefused({ reason: "This release has changed." });
          }
          const replaced = now.get(found.id);
          if (replaced) before.set(found.id, replaced);
          return store({
            ...found,
            installedAt: "2026-12-26T11:00:00.000Z",
            enabled: replaced?.enabled ?? true,
            previousVersion: replaced?.version ?? null,
          });
        }),
      setEnabled: (id, enabled) => Effect.map(find(id), (plugin) => store({ ...plugin, enabled })),
      goBack: (id) =>
        Effect.gen(function* () {
          const plugin = yield* find(id);
          const previous = before.get(id);
          if (previous === undefined) {
            return yield* new PluginRefused({
              reason: "There is no earlier version to go back to.",
            });
          }
          before.set(id, plugin);
          return store({ ...previous, previousVersion: plugin.version });
        }),
      remove: (id) =>
        Effect.map(find(id), () => {
          now.delete(id);
          before.delete(id);
        }),
    };
  });

/** In-memory jobs that never download anything. */
const fakeJobs = Layer.sync(Jobs, () => {
  const jobs = new Map<string, Job>();
  const get = (id: string) =>
    Effect.suspend(() => {
      const job = jobs.get(id);
      return job ? Effect.succeed(job) : Effect.fail(new JobNotFound({ id }));
    });
  /** Moves a job to `state` when it is in one of `from`. */
  const change = (
    id: string,
    from: ReadonlyArray<JobState>,
    state: JobState,
    queuePosition?: number,
  ) =>
    get(id).pipe(
      Effect.flatMap((job) => {
        if (!from.includes(job.state)) {
          return Effect.fail(new InvalidJobState({ id, state: job.state }));
        }
        const next = { ...job, state, queuePosition: queuePosition ?? job.queuePosition };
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
          category: input.category ?? "other",
          folder: "",
          sizeBytes: null,
          doneBytes: 0,
          speedBps: 0,
          error: null,
          createdAt: new Date().toISOString(),
          ...creator,
          queuePosition: lastPlace([...jobs.values()]),
        };
        jobs.set(job.id, job);
        return job;
      }),
    get,
    log: (id) => Effect.as(get(id), []),
    list: Effect.sync(() => [...jobs.values()].reverse()),
    pause: (id) => change(id, ["queued", "downloading"], "paused"),
    resume: (id) => change(id, ["paused"], "queued", lastPlace([...jobs.values()])),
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
    // Files are not modelled, so none moves.
    setCategory: (id, category) =>
      Effect.map(get(id), (job) => {
        const next = { ...job, category };
        jobs.set(id, next);
        return next;
      }),
    settingsChanged: Effect.void,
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
    restartRunning: (which) =>
      Effect.sync(
        () =>
          [...jobs.values()].filter(
            (job) => isRunning(job.state) && (which === "all" || job.engine === "ytdlp"),
          ).length,
      ),
    // Emits the current job and ends.
    watch: (id) => Stream.fromEffect(get(id)),
  };
});

/**
 * A runtime over fake jobs, a fake lookup (see `fakeLookup`), fake tools, fake plugins and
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
) =>
  ManagedRuntime.make(Layer.mergeAll(fakeJobs, lookup, fakeTools(tools), fakePlugins(), storage));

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
