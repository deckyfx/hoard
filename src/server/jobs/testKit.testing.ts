import { Effect, Layer, ManagedRuntime, Option, Stream } from "effect";

import { type Cookie, type CreateJob, type Job, JobNotFound } from "../../domain/Job.ts";
import { type JobRecord, JobRepository } from "../ports/JobRepository.ts";
import { Jobs } from "../ports/Jobs.ts";

/** A job repository in memory. `records` outlives a runtime, like a database. */
export const memoryRepository = () => {
  const records = new Map<string, JobRecord>();
  /**
   * After `skip` good calls of `list`, the next `fail` ones die, and so do the
   * next `updates` calls of `update`.
   */
  const faults = { skip: 0, fail: 0, updates: 0 };
  /** How often `find` was called. */
  const calls = { find: 0 };
  const layer = Layer.succeed(JobRepository, {
    insert: (record) => Effect.sync(() => void records.set(record.id, record)),
    find: (id) =>
      Effect.sync(() => {
        calls.find += 1;
        return Option.fromUndefinedOr(records.get(id));
      }),
    list: Effect.sync(() => {
      if (faults.skip > 0) faults.skip -= 1;
      else if (faults.fail > 0) {
        faults.fail -= 1;
        throw new Error("Storage is unavailable");
      }
      return [...records.values()].map(({ cookies, ...record }) => ({
        ...record,
        hasCookies: cookies !== null,
      }));
    }),
    update: (id, patch) =>
      Effect.suspend(() => {
        if (faults.updates > 0) {
          faults.updates -= 1;
          return Effect.die(new Error("Storage is unavailable"));
        }
        const record = records.get(id);
        if (!record) return Effect.fail(new JobNotFound({ id }));
        const next = { ...record, ...patch };
        records.set(id, next);
        return Effect.succeed(next);
      }),
  });
  return { records, faults, calls, layer };
};

/** A job core running for one test, with `await` helpers. */
export const startJobs = (layer: Layer.Layer<Jobs>) => {
  const runtime = ManagedRuntime.make(layer);
  // Build now, as the server does, so queued jobs resume without a first call.
  runtime.runFork(Effect.void);
  const run = <A, E>(use: (jobs: Jobs["Service"]) => Effect.Effect<A, E>) =>
    runtime.runPromise(Jobs.pipe(Effect.flatMap(use)));
  return {
    run,
    /** Waits for the first state of the job that matches. */
    until: async (id: string, matches: (job: Job) => boolean): Promise<Job> => {
      const found = await run((jobs) =>
        jobs
          .watch(id)
          .pipe(
            Stream.filter(matches),
            Stream.take(1),
            Stream.runCollect,
            Effect.timeout("30 seconds"),
          ),
      );
      const [job] = found;
      if (!job) throw new Error("The job finished without reaching the expected state");
      return job;
    },
    dispose: () => runtime.dispose(),
  };
};

/** A job request with nothing optional set. */
export const request = (url: string, extra: Partial<CreateJob> = {}): CreateJob => ({
  url,
  tags: [],
  cookies: [],
  ...extra,
});

/** A session cookie, host only unless said otherwise. */
export const cookie = (
  domain: string,
  name: string,
  value: string,
  extra: Partial<Cookie> = {},
): Cookie => ({
  domain,
  name,
  value,
  path: "/",
  secure: false,
  httpOnly: true,
  hostOnly: true,
  ...extra,
});

/** Polls until `ready` is true. */
export const eventually = async (ready: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await Bun.sleep(10);
  }
};
