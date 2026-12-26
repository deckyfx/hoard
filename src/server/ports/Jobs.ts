import { Context, type Effect, type Stream } from "effect";

import type { CategoryNotFound } from "../../domain/Category.ts";
import type {
  CreateJob,
  FileRefused,
  InvalidJobState,
  Job,
  JobCreator,
  JobLogEntry,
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
    create(
      input: CreateJob,
      creator: JobCreator,
    ): Effect.Effect<Job, UrlRefused | CategoryNotFound>;
    get(id: string): Effect.Effect<Job, JobNotFound>;
    /** What happened to the job, oldest first: the newest `LIMITS.logEntries` entries. */
    log(id: string): Effect.Effect<ReadonlyArray<JobLogEntry>, JobNotFound>;
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<Job>>;
    pause(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /** Only paused jobs: a finished job's cookies are gone. */
    resume(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /**
     * Removes the job in any state. An unfinished one is stopped first and its
     * partial files are deleted; a finished one keeps its file unless
     * `deleteFile`, which deletes the file under its stored name (a file already
     * gone is `missing`). A job that finishes while it is being stopped counts as
     * finished. Fails, changing nothing, when the file may not be deleted.
     */
    remove(
      id: string,
      options: RemoveOptions,
    ): Effect.Effect<RemovedJob, JobNotFound | FileRefused>;
    /**
     * Stops every running download and starts it again in its own slot, from its
     * partial file, so it takes the current settings. Returns how many were
     * stopped and rescheduled: it answers once each new run is forked, before
     * aria2 has relaunched, so the count is not proof that a new process runs.
     * Each restarted download takes the limit stored at the moment it starts; if
     * the settings cannot be read then, the last value read is used (logged). A
     * download whose server cannot resume starts over from the first byte, as
     * any resume does (the engine deletes the partial file and fetches it anew).
     *
     * @param which - `ytdlp` leaves out plain files: aria2 uses none of the
     *   programs updated from the Tools page, and a file whose server cannot
     *   resume would start over for nothing. It leaves out jobs of unknown kind
     *   too: they are being looked up, and their download starts later.
     */
    restartRunning(which: "all" | "ytdlp"): Effect.Effect<number>;
    /**
     * Moves a waiting job in the queue, to just before another one, or to the
     * end for `null`. Before one that has just started is the front.
     */
    move(id: string, before: string | null): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /**
     * Puts the job in a category, which then stays whatever its file turns out to
     * be. A finished job's file moves to that category's folder while downloads
     * are sorted into folders, with a counter if its name is taken there; one
     * that is gone already is not an error. Fails, changing nothing, when the
     * file may not be moved.
     */
    setCategory(
      id: string,
      category: string,
    ): Effect.Effect<Job, JobNotFound | CategoryNotFound | FileRefused>;
    /** Starts waiting jobs if the settings now let more run. */
    readonly settingsChanged: Effect.Effect<void>;
    /** The job now, then every change. Ends once the job is finished or removed. */
    watch(id: string): Stream.Stream<Job, JobNotFound>;
  }
>()("hoard/Jobs") {}
