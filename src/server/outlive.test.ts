/**
 * The owner's rule: a job never depends on the key or session that created it.
 * Deleting a key, signing out, a password reset or removing an admin only stops
 * that caller from watching and from making new requests. Its jobs keep their
 * state, stay listed and controllable by everyone else, and can still finish.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { Layer, ManagedRuntime } from "effect";

import type { Job, JobState } from "../domain/Job.ts";
import { createApp } from "./app.ts";
import { hostGuardLayer } from "./jobs/hostGuard.ts";
import { jobCoreLayer } from "./jobs/service.ts";
import { eventually, fakeEngine, fakeLookup, memorySettings } from "./jobs/testKit.testing.ts";
import { Admins } from "./ports/Admins.ts";
import { ApiKeys } from "./ports/ApiKeys.ts";
import { JobRepository } from "./ports/JobRepository.ts";
import {
  type Call,
  call,
  fakePlugins,
  fakeTools,
  memoryStorage,
  signIn,
  TEST_ADMIN,
  TEST_KEY,
  TEST_ORIGIN,
  TEST_OTHER_KEY,
} from "./testing.ts";

const SRC = resolve(import.meta.dir, "..");

describe("job and engine code", () => {
  /** Every module `entry` reaches through relative imports, tests left out. */
  const reachable = async (entries: ReadonlyArray<string>): Promise<Set<string>> => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const queue = [...entries];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const { imports } = transpiler.scan(await Bun.file(file).text());
      for (const { path } of imports) {
        if (path.startsWith(".") && path.endsWith(".ts")) queue.push(resolve(dirname(file), path));
      }
    }
    return seen;
  };

  test("never import API keys, admins or sessions, even indirectly", async () => {
    const entries = await Array.fromAsync(
      new Bun.Glob("server/{jobs,engines}/**/*.ts").scan({ cwd: SRC, absolute: true }),
    );
    const sources = entries.filter((file) => !file.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(5);
    const reached = [...(await reachable(sources))].map((file) => relative(SRC, file));
    const forbidden = reached.filter((file) =>
      /^server\/(ports\/(ApiKeys|Admins)|db\/|routes\/|auth\/|cli\/)|^domain\/(ApiKey|Auth)\.ts$/.test(
        file,
      ),
    );
    expect(forbidden).toEqual([]);
  });
});

/** Who makes a request: a key, or a signed-in admin's cookie. */
type Caller = Pick<Call, "key" | "cookie">;

const PUBLIC = "93.184.216.34";
const NEW_PASSWORD = "a brand new password";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The real job core over a fake engine and the real stores, behind the real routes. */
const world = (concurrency: number) => {
  const downloadDir = mkdtempSync(join(tmpdir(), "hoard-outlive-"));
  cleanups.push(() => rmSync(downloadDir, { recursive: true, force: true }));
  const engine = fakeEngine();
  const runtime = ManagedRuntime.make(
    jobCoreLayer({
      downloadDir,
      secret: "outlive-secret-outlive-secret-outlive",
      resolveRetryMillis: 5,
      storageRetryMillis: 5,
    }).pipe(
      Layer.provide(engine.layer),
      Layer.provide(memorySettings({ simultaneousDownloads: concurrency }).layer),
      Layer.provideMerge(fakeLookup().layer),
      Layer.provide(hostGuardLayer([], async () => [PUBLIC])),
      Layer.provideMerge(memoryStorage),
      Layer.merge(Layer.merge(fakeTools(), fakePlugins())),
    ),
  );
  cleanups.push(() => runtime.dispose());
  const app = createApp(runtime, { recheckMillis: 20 });

  /** A signed-in change carries this server's Origin, as the dashboard's would. */
  const send = (path: string, caller: Caller, extra: Call = {}) =>
    call(app, path, { ...caller, ...(caller.cookie ? { origin: TEST_ORIGIN } : {}), ...extra });

  const get = async (id: string, caller: Caller): Promise<Job> => {
    const response = await send(`/api/jobs/${id}`, caller);
    expect(response.status).toBe(200);
    return response.json();
  };

  const create = async (caller: Caller): Promise<string> => {
    const body = { url: `http://files.example/${crypto.randomUUID()}`, cookies: [] };
    const response = await send("/api/jobs", caller, { method: "POST", body });
    expect(response.status).toBe(200);
    return ((await response.json()) as Job).id;
  };

  const control = async (id: string, action: "pause" | "resume", caller: Caller) =>
    (await send(`/api/jobs/${id}/${action}`, caller, { method: "POST" })).status;

  /** Removes a job; the answer's status. */
  const remove = async (id: string, caller: Caller) =>
    (await send(`/api/jobs/${id}`, caller, { method: "DELETE" })).status;

  const listed = async (caller: Caller): Promise<ReadonlyArray<string>> => {
    const response = await send("/api/jobs", caller);
    expect(response.status).toBe(200);
    return ((await response.json()) as ReadonlyArray<Job>).map((job) => job.id);
  };

  /** Waits until the job, read with another key, matches. */
  const until = async (id: string, matches: (job: Job) => boolean): Promise<void> => {
    for (let i = 0; i < 500; i += 1) {
      if (matches(await get(id, { key: TEST_OTHER_KEY }))) return;
      await Bun.sleep(10);
    }
    throw new Error(`Job ${id} never reached the expected state`);
  };

  /** Waits until the engine is running the job. */
  const downloading = async (id: string) => {
    await until(id, (job) => job.state === "downloading");
    await eventually(() => engine.running.has(id));
  };

  return { runtime, app, engine, send, get, create, control, remove, listed, until, downloading };
};

type World = ReturnType<typeof world>;

/** How a caller ends, and who it was. */
interface Ending {
  /** The caller that creates the jobs. */
  readonly creator: (w: World) => Promise<Caller>;
  readonly end: (w: World, creator: Caller) => Promise<void>;
  /** The admin's password once the caller has ended. */
  readonly password: string;
}

const ENDINGS: Readonly<Record<string, Ending>> = {
  "its key is deleted from the dashboard": {
    creator: async () => ({ key: TEST_KEY }),
    end: async (w) => {
      const cookie = await signIn(w.app);
      expect((await w.send("/api/keys/laptop", { cookie }, { method: "DELETE" })).status).toBe(200);
    },
    password: TEST_ADMIN.password,
  },
  "its key is deleted from the command line": {
    creator: async () => ({ key: TEST_KEY }),
    end: (w) => w.runtime.runPromise(ApiKeys.use((keys) => keys.remove("laptop"))).then(() => {}),
    password: TEST_ADMIN.password,
  },
  "its admin signs out": {
    creator: async (w) => ({ cookie: await signIn(w.app) }),
    end: async (w, creator) => {
      expect((await w.send("/api/logout", creator, { method: "POST" })).status).toBe(200);
    },
    password: TEST_ADMIN.password,
  },
  "its admin's password is reset": {
    creator: async (w) => ({ cookie: await signIn(w.app) }),
    end: (w) =>
      w.runtime
        .runPromise(Admins.use((admins) => admins.set(TEST_ADMIN.username, NEW_PASSWORD)))
        .then(() => {}),
    password: NEW_PASSWORD,
  },
  "its admin is removed": {
    creator: async (w) => {
      await w.runtime.runPromise(Admins.use((admins) => admins.set("helper", NEW_PASSWORD)));
      return { cookie: await signIn(w.app, { username: "helper", password: NEW_PASSWORD }) };
    },
    end: (w) => w.runtime.runPromise(Admins.use((admins) => admins.remove("helper"))),
    password: TEST_ADMIN.password,
  },
};

/** Puts a job, made by `creator`, into one state. */
type Enter = (w: World, id: string, creator: Caller) => Promise<void>;

/** Writes a state only an engine with a resolver would set, while the download runs. */
const engineState =
  (state: JobState): Enter =>
  async (w, id) => {
    await w.downloading(id);
    await w.runtime.runPromise(JobRepository.use((jobs) => jobs.update(id, { state })));
  };

const STATES: Readonly<Record<JobState, Enter>> = {
  // A blocker holds the only slot; see `startBlocker`.
  queued: async (w, id) => w.until(id, (job) => job.state === "queued"),
  resolving: engineState("resolving"),
  downloading: (w, id) => w.downloading(id),
  "post-processing": engineState("post-processing"),
  done: async (w, id) => {
    await w.downloading(id);
    w.engine.complete(id);
    await w.until(id, (job) => job.state === "done");
  },
  failed: async (w, id) => {
    await w.downloading(id);
    w.engine.fail(id, "The host went away");
    await w.until(id, (job) => job.state === "failed");
  },
  paused: async (w, id, creator) => {
    await w.downloading(id);
    expect(await w.control(id, "pause", creator)).toBe(200);
  },
};

const FINISHED: ReadonlySet<JobState> = new Set(["done", "failed"]);

/**
 * Opens a watch response the test relies on: it must be a live stream that has
 * sent its first event, so an error answer or a stream that closed at once
 * cannot pass as "ended because the key was deleted".
 */
const openStream = async (response: Response): Promise<ReadableStreamDefaultReader<Uint8Array>> => {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toStartWith("text/event-stream");
  const reader = response.body!.getReader();
  expect((await reader.read()).done).toBe(false);
  return reader;
};

/** Follows an opened stream: `ended()` says whether it has closed yet, `endsSoon` whether it does within two seconds. */
const follow = (reader: ReadableStreamDefaultReader<Uint8Array>) => {
  let closed = false;
  const endsSoon = Promise.race([
    (async () => {
      while (!(await reader.read()).done) continue;
      closed = true;
      return true;
    })(),
    Bun.sleep(2000).then(() => false),
  ]);
  return { ended: () => closed, endsSoon };
};

for (const [ending, { creator: makeCreator, end, password }] of Object.entries(ENDINGS)) {
  describe(`a job outlives its creator when ${ending}`, () => {
    test.each(Object.keys(STATES) as JobState[])("while %s", async (state) => {
      const w = world(state === "queued" ? 1 : 3);
      const other: Caller = { key: TEST_OTHER_KEY };
      const blocker = state === "queued" ? await w.create(other) : null;
      if (blocker) await w.downloading(blocker);

      const creator = await makeCreator(w);
      const finished = FINISHED.has(state);
      const keep = await w.create(creator);
      // A second job, for the remove by someone else.
      const drop = finished ? null : await w.create(creator);
      for (const id of [keep, drop]) if (id) await STATES[state](w, id, creator);

      const watching = finished
        ? null
        : await openStream(await w.send(`/api/jobs/${keep}/events`, creator));
      const following = watching ? follow(watching) : null;
      const before = await w.get(keep, other);
      expect(before.state).toBe(state);
      const count = (await w.listed(other)).length;

      // Still open just before the caller ends: only the ending may close it.
      if (following) expect(following.ended()).toBe(false);
      await end(w, creator);

      // Only the watching stops, and the creator can do nothing more.
      if (following) expect(await following.endsSoon).toBe(true);
      expect((await w.send(`/api/jobs/${keep}`, creator)).status).toBe(401);

      // The job is as it was, and nothing was deleted.
      expect(await w.get(keep, other)).toEqual(before);
      const admin: Caller = {
        cookie: await signIn(w.app, { username: TEST_ADMIN.username, password }),
      };
      for (const caller of [other, admin]) {
        const ids = await w.listed(caller);
        expect(ids).toHaveLength(count);
        expect(ids).toContain(keep);
      }

      if (finished) {
        for (const action of ["pause", "resume"] as const) {
          expect(await w.control(keep, action, other)).toBe(409);
        }
        expect(await w.get(keep, admin)).toEqual(before);
        return;
      }

      // Anyone else still controls it, and it still finishes.
      if (drop) {
        expect(await w.remove(drop, admin)).toBe(200);
        expect((await w.send(`/api/jobs/${drop}`, other)).status).toBe(404);
      }
      if (state !== "paused") expect(await w.control(keep, "pause", other)).toBe(200);
      expect(await w.control(keep, "resume", admin)).toBe(200);
      if (blocker) {
        await w.until(keep, (job) => job.state === "queued");
        w.engine.complete(blocker);
      }
      await w.downloading(keep);
      w.engine.complete(keep);
      await w.until(keep, (job) => job.state === "done");
      expect(await w.get(keep, admin)).toMatchObject({
        createdBy: before.createdBy,
        createdByKeyId: before.createdByKeyId,
      });
    });
  });
}
