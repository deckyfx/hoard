import { Schema } from "effect";

/**
 * Where a job is in its life.
 * `queued → downloading → done | failed | paused`; a `ytdlp` job goes
 * `queued → resolving → downloading → post-processing → done`. There is no
 * cancelled state: removing a job takes it off the list.
 */
export const JobState = Schema.Literals([
  "queued",
  "resolving",
  "downloading",
  "post-processing",
  "done",
  "failed",
  "paused",
]);

/** Decoded form of {@link JobState}. */
export type JobState = typeof JobState.Type;

/** Whether a job is being worked on: looked up, transferring, or being put together. */
export const isRunning = (state: JobState): boolean =>
  state === "resolving" || state === "downloading" || state === "post-processing";

/** Whether a job can never run again. Its cookies must be deleted by then. */
export const isFinished = (state: JobState): boolean => state === "done" || state === "failed";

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

/**
 * What downloads a job: `aria2` fetches a file by its address; `ytdlp` takes a
 * page of a streaming site (YouTube and others) and fetches its video or audio.
 */
export const Engine = Schema.Literals(["aria2", "ytdlp"]);

/** Decoded form of {@link Engine}. */
export type Engine = typeof Engine.Type;

/** The heights a streaming download may be capped at; `null` in {@link Media} is the best there is. */
export const MAX_HEIGHTS = [1080, 720, 480] as const;

/**
 * What to take from a streaming site, for `ytdlp` jobs: the video with its
 * sound (MP4 when the site has it, else MKV), or only the sound (M4A when the
 * site has it). The server turns this into yt-dlp's options; options are never
 * taken from clients.
 */
export const Media = Schema.Struct({
  kind: Schema.Literals(["video", "audio"]),
  /** Highest video height to take, for `video`; `null` for the best there is. */
  maxHeight: Schema.NullOr(Schema.Literals(MAX_HEIGHTS)),
});

/** Decoded form of {@link Media}. */
export type Media = typeof Media.Type;

/** What a `ytdlp` job takes when the client names nothing: the best video with its sound. */
export const DEFAULT_MEDIA: Media = { kind: "video", maxHeight: null };

/** A job as clients see it. It never carries cookies. */
export const Job = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  engine: Engine,
  /** What a `ytdlp` job takes; `null` for `aria2`. */
  media: Schema.NullOr(Media),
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
   * The id of the key that added it, so a deleted key's name, taken again by a
   * new key, is told apart: compare with `id` in `GET /api/keys`; a missing id
   * is a deleted key. `null` when no key did.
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
  /** `aria2` when absent. */
  engine: Schema.optionalKey(Engine),
  /** Only for `ytdlp`, which takes {@link DEFAULT_MEDIA} when it is absent. */
  media: Schema.optionalKey(Media),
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
 * - `kept`: a finished job, removed without deleting its file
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
