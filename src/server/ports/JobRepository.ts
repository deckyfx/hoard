import { Context, type Effect, type Option } from "effect";

import type { Job, JobLogEntry, JobNotFound } from "../../domain/Job.ts";

/** A job as stored: the public fields plus what the engine needs. */
export interface JobRecord extends Job {
  readonly referer: string | null;
  readonly userAgent: string | null;
  /** A person chose the category, so finding out the file's name does not change it. */
  readonly categoryChosen: boolean;
  /** Encrypted cookies; `null` when there are none or the job is finished. */
  readonly cookies: Uint8Array | null;
}

/** A job in a listing: its cookie blob stays in storage. */
export interface ListedJob extends Omit<JobRecord, "cookies"> {
  readonly hasCookies: boolean;
}

/**
 * Fields that can change after a job is added. Who added it never changes; its
 * engine and media change only once, when an `auto` job is settled.
 */
export type JobPatch = Partial<
  Omit<JobRecord, "id" | "createdAt" | "createdBy" | "createdByKeyId">
>;

/** Persistent job storage. Storage failures are defects. */
export class JobRepository extends Context.Service<
  JobRepository,
  {
    insert(record: JobRecord): Effect.Effect<void>;
    find(id: string): Effect.Effect<Option.Option<JobRecord>>;
    /** Oldest first. */
    readonly list: Effect.Effect<ReadonlyArray<ListedJob>>;
    update(id: string, patch: JobPatch): Effect.Effect<JobRecord, JobNotFound>;
    /** Stores the jobs' places in the queue, all or none; a job that is gone is skipped. */
    reorder(places: ReadonlyArray<Pick<Job, "id" | "queuePosition">>): Effect.Effect<void>;
    /**
     * Adds to the job's log and drops its oldest entries beyond `LIMITS.logEntries`.
     * The job must exist.
     */
    appendLog(id: string, entry: Omit<JobLogEntry, "id">): Effect.Effect<void>;
    /** The job's log, oldest first; empty for a job that is gone. */
    log(id: string): Effect.Effect<ReadonlyArray<JobLogEntry>>;
    /** Deletes the job's record, cookies and log included. `false` when there was none. */
    remove(id: string): Effect.Effect<boolean>;
  }
>()("hoard/JobRepository") {}
