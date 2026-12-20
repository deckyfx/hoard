import { Effect, Layer, ManagedRuntime, Stream } from "effect";

import { type ApiKeyInfo, Unauthorized } from "../domain/ApiKey.ts";
import { InvalidJobState, type Job, JobNotFound, type JobState } from "../domain/Job.ts";
import { ApiKeys } from "./ports/ApiKeys.ts";
import { Jobs } from "./ports/Jobs.ts";

/** Secrets the fake key store accepts. */
export const TEST_ADMIN_KEY = "hk_test_admin";
export const TEST_READ_KEY = "hk_test_read";

const info = (name: string, scopes: ApiKeyInfo["scopes"]): ApiKeyInfo => ({
  name,
  scopes,
  createdAt: "2026-01-01T00:00:00.000Z",
  revokedAt: null,
});

const KEYS: Readonly<Record<string, ApiKeyInfo>> = {
  [TEST_ADMIN_KEY]: info("admin", ["admin"]),
  [TEST_READ_KEY]: info("reader", ["jobs:read"]),
};

const fakeApiKeys = Layer.succeed(ApiKeys, {
  authenticate: (secret) => {
    const key = KEYS[secret];
    return key ? Effect.succeed(key) : Effect.fail(new Unauthorized());
  },
  create: (name, scopes) => Effect.succeed({ secret: `hk_test_${name}`, info: info(name, scopes) }),
  list: Effect.succeed(Object.values(KEYS)),
  revoke: () => Effect.succeed(false),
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
    create: (input) =>
      Effect.sync(() => {
        const job: Job = {
          id: crypto.randomUUID(),
          url: input.url,
          fileName: input.fileName ?? null,
          state: "queued",
          tags: input.tags,
          sizeBytes: null,
          doneBytes: 0,
          speedBps: 0,
          error: null,
          createdAt: new Date().toISOString(),
        };
        jobs.set(job.id, job);
        return job;
      }),
    get,
    list: Effect.sync(() => [...jobs.values()].reverse()),
    pause: (id) => move(id, ["queued", "downloading"], "paused"),
    resume: (id) => move(id, ["paused"], "queued"),
    cancel: (id) => move(id, ["queued", "downloading", "paused"], "cancelled"),
    // Emits the current job and ends.
    watch: (id) => Stream.fromEffect(get(id)),
  };
});

/** A runtime over the fakes, for tests of the routes and their clients. */
export const testRuntime = () => ManagedRuntime.make(Layer.merge(fakeJobs, fakeApiKeys));
