import { Context, type Effect, type Stream } from "effect";

import type {
  CreateJob,
  FileRefused,
  InvalidJobState,
  Job,
  JobCreator,
  JobNotFound,
  RemovedJob,
  UrlRefused,
} from "../../domain/Job.ts";

/** How a job is removed. */
export interface RemoveOptions {
  /**
   * Also delete the file of a finished job, if it lies inside the download
   * folder. An unfinished job's partial files are always deleted.
   */
  readonly deleteFile: boolean;
}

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
    /**
     * Removes the job in any state. An unfinished one is stopped first and its
     * partial files are deleted; a finished one keeps its file unless
     * `deleteFile`. A job that finishes while it is being stopped counts as
     * finished. Fails, changing nothing, when the file may not be deleted.
     */
    remove(
      id: string,
      options: RemoveOptions,
    ): Effect.Effect<RemovedJob, JobNotFound | FileRefused>;
    /**
     * Stops every running download and starts it again in its own slot, from its
     * partial file, so it takes the current settings. Returns how many restarted.
     */
    readonly restartRunning: Effect.Effect<number>;
    /** The job now, then every change. Ends once the job is finished or removed. */
    watch(id: string): Stream.Stream<Job, JobNotFound>;
  }
>()("hoard/Jobs") {}
