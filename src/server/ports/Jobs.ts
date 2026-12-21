import { Context, type Effect, type Stream } from "effect";

import type {
  CreateJob,
  InvalidJobState,
  Job,
  JobCreator,
  JobNotFound,
  UrlRefused,
} from "../../domain/Job.ts";

/** The job core the HTTP routes call. */
export class Jobs extends Context.Service<
  Jobs,
  {
    /** `creator` is a label stored with the job; the job never depends on it. */
    create(input: CreateJob, creator: JobCreator): Effect.Effect<Job, UrlRefused>;
    get(id: string): Effect.Effect<Job, JobNotFound>;
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<Job>>;
    pause(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /** Only paused jobs: a finished job's cookies are gone. */
    resume(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /** Stops the job and deletes its partial files. */
    cancel(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /** The job now, then every change. Ends once the job is finished. */
    watch(id: string): Stream.Stream<Job, JobNotFound>;
  }
>()("hoard/Jobs") {}
