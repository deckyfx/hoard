import { Context, type Effect, type Option } from "effect";

import type { Job, JobNotFound } from "../../domain/Job.ts";

/** A job as stored: the public fields plus what the engine needs. */
export interface JobRecord extends Job {
  readonly referer: string | null;
  readonly userAgent: string | null;
  /** Encrypted cookies; `null` when there are none or the job is finished. */
  readonly cookies: Uint8Array | null;
  /**
   * Identity of the file a done job published, read when it was published: its
   * device, inode, size and modification time (ms). Deleting the file with the
   * job requires all four to match. `null` while unfinished, and for jobs that
   * finished before this was recorded, whose files are then never deleted.
   */
  readonly publishedDev: number | null;
  readonly publishedIno: number | null;
  readonly publishedSize: number | null;
  readonly publishedMtimeMs: number | null;
}

/** A job in a listing: its cookie blob stays in storage. */
export interface ListedJob extends Omit<JobRecord, "cookies"> {
  readonly hasCookies: boolean;
}

/** Fields that can change after a job is added. Who added it never changes. */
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
    /** Deletes the job's record, cookies included. `false` when there was none. */
    remove(id: string): Effect.Effect<boolean>;
  }
>()("hoard/JobRepository") {}
