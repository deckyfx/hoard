import { Schema } from "effect";

/**
 * Where a job is in its life.
 * `queued → downloading → done | failed | paused | cancelled`.
 * `resolving` and `post-processing` are reserved for yt-dlp.
 */
export const JobState = Schema.Literals([
  "queued",
  "resolving",
  "downloading",
  "post-processing",
  "done",
  "failed",
  "paused",
  "cancelled",
]);

/** Decoded form of {@link JobState}. */
export type JobState = typeof JobState.Type;

/** Whether a job can never run again. Its cookies must be deleted by then. */
export const isFinished = (state: JobState): boolean =>
  state === "done" || state === "failed" || state === "cancelled";

/** Limits that keep one API key from exhausting the server. */
export const LIMITS = {
  /** Largest request body the server reads. */
  requestBytes: 1024 * 1024,
  /** All cookie fields of one job together, in UTF-8 bytes. */
  cookieBytes: 64 * 1024,
  tagLength: 64,
  fileNameLength: 255,
  /** Jobs that are queued, running or paused. */
  unfinishedJobs: 500,
  /** Jobs returned by the list route, newest first. */
  listedJobs: 200,
  /** Progress streams one API key or one admin session may hold open at once. */
  streamsPerCaller: 32,
} as const;

/** UTF-8 size of the text in a job's cookies, for {@link LIMITS}. */
export const cookieBytes = (
  cookies: ReadonlyArray<{ domain: string; path: string; name: string; value: string }>,
): number =>
  // Field by field: joined, two lone surrogates would count as one character.
  cookies
    .flatMap((c) => [c.domain, c.path, c.name, c.value])
    .reduce((total, field) => total + Buffer.byteLength(field), 0);

/** A job as clients see it. It never carries cookies. */
export const Job = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  /** Name in the download folder; `null` until the engine picks one. */
  fileName: Schema.NullOr(Schema.String),
  state: JobState,
  tags: Schema.Array(Schema.String),
  sizeBytes: Schema.NullOr(Schema.Finite),
  doneBytes: Schema.Finite,
  speedBps: Schema.Finite,
  error: Schema.NullOr(Schema.String),
  /** ISO 8601. */
  createdAt: Schema.String,
  /**
   * Who added the job, for display only: a key name or `dashboard`; `null` for
   * jobs from before this was recorded. The job does not depend on it.
   */
  createdBy: Schema.NullOr(Schema.String),
  /**
   * The id of the key that added it, so a revoked key's reused name is told
   * apart: compare with `id` in `GET /api/keys`. `null` when no key did.
   */
  createdByKeyId: Schema.NullOr(Schema.Finite),
});

/** Decoded form of {@link Job}. */
export type Job = typeof Job.Type;

/** A browser cookie, with what is needed to keep it on its own domain. */
export const Cookie = Schema.Struct({
  domain: Schema.String,
  path: Schema.String,
  name: Schema.String,
  value: Schema.String,
  secure: Schema.Boolean,
  httpOnly: Schema.Boolean,
  hostOnly: Schema.Boolean,
  /** Unix seconds; absent for session cookies. */
  expirationDate: Schema.optionalKey(Schema.Finite),
});

/** Decoded form of {@link Cookie}. */
export type Cookie = typeof Cookie.Type;

/** What a client sends to add a download. */
export const CreateJob = Schema.Struct({
  url: Schema.String,
  fileName: Schema.optionalKey(Schema.String),
  tags: Schema.Array(Schema.String),
  referer: Schema.optionalKey(Schema.String),
  userAgent: Schema.optionalKey(Schema.String),
  cookies: Schema.Array(Cookie),
});

/** Decoded form of {@link CreateJob}. */
export type CreateJob = typeof CreateJob.Type;

/** Who is adding a job, as recorded on it. */
export type JobCreator = Pick<Job, "createdBy" | "createdByKeyId">;

/** The label of jobs added by a signed-in admin. */
export const DASHBOARD = "dashboard";

/** No job has this id. */
export class JobNotFound extends Schema.TaggedError<JobNotFound>()("JobNotFound", {
  id: Schema.String,
}) {}

/** The job's state doesn't allow the requested change. */
export class InvalidJobState extends Schema.TaggedError<InvalidJobState>()("InvalidJobState", {
  id: Schema.String,
  state: JobState,
}) {}

/** The server will not download this URL. `reason` is safe to show. */
export class UrlRefused extends Schema.TaggedError<UrlRefused>()("UrlRefused", {
  reason: Schema.String,
}) {}

/**
 * What removing a job did to its files.
 * - `deleted`: the finished file was deleted, as asked
 * - `missing`: deleting was asked, but the file was already gone; not an error
 * - `kept`: a finished job, removed without deleting its file; or deleting was
 *   asked, but the file under its name is not the one it published (its device,
 *   inode, size or modification time differ from those recorded at publish), or
 *   the job finished before that identity was recorded
 * - `partial-deleted`: an unfinished job, stopped, with its partial files deleted
 */
export const RemovedFile = Schema.Literals(["deleted", "missing", "kept", "partial-deleted"]);

/** Decoded form of {@link RemovedFile}. */
export type RemovedFile = typeof RemovedFile.Type;

/** The answer of `DELETE /api/jobs/:id`. */
export const RemovedJob = Schema.Struct({
  removed: Schema.Literal(true),
  file: RemovedFile,
});

/** Decoded form of {@link RemovedJob}. */
export type RemovedJob = typeof RemovedJob.Type;

/**
 * The finished file is not one Hoard may delete: its name leads outside the
 * download folder, or it is not a regular file (a link, a folder). The job is
 * left as it was. `reason` is safe to show.
 */
export class FileRefused extends Schema.TaggedError<FileRefused>()("FileRefused", {
  reason: Schema.String,
}) {}
