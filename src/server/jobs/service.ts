import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

import {
  Cause,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Queue,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import { CategoryNotFound, detectCategory, OTHER } from "../../domain/Category.ts";
import {
  type Cookie,
  type CreateJob,
  type Engine,
  FileRefused,
  InvalidJobState,
  DEFAULT_MEDIA,
  isFinished,
  isRunning,
  type Job,
  JobNotFound,
  type JobState,
  LIMITS,
  type LogLevel,
  type Media,
  type RemovedFile,
  UrlRefused,
} from "../../domain/Job.ts";
import {
  DownloadEngine,
  EngineError,
  type EnginePhase,
  type EngineProgress,
  type EngineRequest,
  type Note,
  type PublishedFile,
} from "../ports/DownloadEngine.ts";
import { Categories } from "../ports/Categories.ts";
import {
  type JobPatch,
  type JobRecord,
  JobRepository,
  type ListedJob,
} from "../ports/JobRepository.ts";
import { Jobs } from "../ports/Jobs.ts";
import { PageLookup } from "../ports/PageLookup.ts";
import { Settings } from "../ports/Settings.ts";
import { type CookiesUnreadable, makeCookieCipher } from "./cookieCipher.ts";
import { sanitizeFileName } from "./fileName.ts";
import { HostGuard } from "./hostGuard.ts";
import { checkPublishedFile, deletePublishedFile, movePublishedFile } from "./publishedFile.ts";
import { lastPlace, placesAfterMove, queueOf } from "../../domain/queue.ts";
import { checkAddress, originOnly } from "./requestChecks.ts";

/** Settings of the job core itself. */
export interface JobCoreOptions {
  readonly downloadDir: string;
  readonly secret: string;
  /** First wait before a host that did not resolve is tried again. */
  readonly resolveRetryMillis?: number;
  /** Wait before scheduling is tried again after a storage error. */
  readonly storageRetryMillis?: number;
}

/** A host that did not resolve may resolve later, so starting retries it. */
class HostUnresolved extends Schema.TaggedError<HostUnresolved>()("HostUnresolved", {
  reason: Schema.String,
}) {}

/**
 * What was fetched is kept, and the job waits to be resumed: the bytes could
 * not be moved into the download folder, or the engine's `ResumableFailure`
 * (its processing failed, or a later attempt was refused).
 */
class PublishFailed extends Schema.TaggedError<PublishFailed>()("PublishFailed", {
  reason: Schema.String,
}) {}

/** A job whose engine is known: every job but an `auto` one that has not been looked up yet. */
type Settled<R extends JobRecord | ListedJob> = R & { readonly engine: Engine };

/** What is known of a job's file name: its own, else the last part of its address. */
const nameHint = ({ fileName, url }: Pick<Job, "fileName" | "url">): string | null =>
  fileName ?? new URL(url).pathname.split("/").at(-1) ?? null;

const isSettled = <R extends JobRecord | ListedJob>(record: R): record is Settled<R> =>
  record.engine !== "auto";

/** A job that holds a download slot. */
interface Slot {
  fiber?: Fiber.Fiber<void>;
}

/** What watchers hear: a job as it was just saved, or that it was removed. */
type Change =
  { readonly _tag: "Saved"; readonly job: Job } | { readonly _tag: "Removed"; readonly id: string };

/** A {@link Change} that carries a job. */
type Saved = Extract<Change, { readonly _tag: "Saved" }>;

const saved = (job: Job): Change => ({ _tag: "Saved", job });

/** The fields clients may see. Listed one by one so nothing else slips out. */
const toJob = (record: JobRecord | ListedJob): Job => ({
  id: record.id,
  url: record.url,
  engine: record.engine,
  media: record.media,
  fileName: record.fileName,
  state: record.state,
  category: record.category,
  folder: record.folder,
  sizeBytes: record.sizeBytes,
  doneBytes: record.doneBytes,
  speedBps: record.speedBps,
  error: record.error,
  createdAt: record.createdAt,
  createdBy: record.createdBy,
  createdByKeyId: record.createdByKeyId,
  queuePosition: record.queuePosition,
});

/**
 * The kind of a defect, safe to log: its message can quote stored values, such
 * as a URL or cookie, so only the error's class name is used.
 */
const defectKind = (defect: unknown): string => (defect instanceof Error ? defect.name : "defect");

/** What a change that ends a run says in the job's log; `null` for one that ends none. */
const outcomeEntry = (patch: JobPatch): readonly [level: LogLevel, text: string] | null => {
  switch (patch.state) {
    case "done":
      return ["info", `Saved as ${patch.folder ? `${patch.folder}/` : ""}${patch.fileName}`];
    case "failed":
      return ["error", patch.error ?? "Unexpected error"];
    case "paused":
      return ["error", `Paused, with what it has kept: ${patch.error}`];
    case "queued":
      return ["info", "Hoard was restarted; waiting in the queue again"];
    default:
      return null;
  }
};

/** What each part of a yt-dlp job says in its log as it begins; looking the page up is its start. */
const PHASE_ENTRY: Readonly<Record<EnginePhase, string | null>> = {
  resolving: null,
  downloading: "Downloading",
  "post-processing": "Putting the file together",
};

/** The choices with each subtitle language once, as yt-dlp takes a language once. */
const withoutRepeats = (media: Media): Media => {
  if (media.subtitles === undefined) return media;
  const seen = new Set<string>();
  const subtitles = media.subtitles.filter(({ lang, auto }) => {
    const key = `${auto}:${lang}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...media, subtitles };
};

/** Rejects input that could add a line to aria2's input or cookie file, and choices for another engine. */
const validate = (input: CreateJob): Effect.Effect<URL, UrlRefused> =>
  checkAddress(input).pipe(
    Effect.filterOrFail(
      () => input.media === undefined || input.engine === "ytdlp",
      () => new UrlRefused({ reason: "Video and sound choices are only for streaming sites" }),
    ),
  );

/**
 * The job core: state changes, the concurrency limit, restart recovery, cookie
 * encryption and progress events, over any {@link DownloadEngine}.
 */
export const jobCoreLayer = (
  options: JobCoreOptions,
): Layer.Layer<
  Jobs,
  never,
  JobRepository | DownloadEngine | HostGuard | Settings | PageLookup | Categories
> =>
  Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const repository = yield* JobRepository;
      const engine = yield* DownloadEngine;
      const guard = yield* HostGuard;
      const settings = yield* Settings;
      const categories = yield* Categories;
      const lookup = yield* PageLookup;
      const scope = yield* Effect.scope;
      const cipher = yield* makeCookieCipher(options.secret);
      /** Serializes state changes. A running job never takes it. */
      const lock = yield* Semaphore.make(1);
      const changes = yield* PubSub.unbounded<Change>();
      const wake = yield* Queue.sliding<void>(1);
      const active = new Map<string, Slot>();
      /** How jobs ended, where storage has not accepted that yet. */
      const unrecorded = new Map<string, JobPatch>();
      /**
       * Jobs a restart stopped but could not start again. The scheduler queues
       * each one that is still recorded as downloading, so it runs again.
       */
      const stranded = new Set<string>();
      const downloadDir = resolve(options.downloadDir);

      mkdirSync(downloadDir, { recursive: true });

      const find = (id: string): Effect.Effect<JobRecord, JobNotFound> =>
        repository.find(id).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new JobNotFound({ id })),
              onSome: Effect.succeed,
            }),
          ),
        );

      /** Stores a change and tells the watchers. The job must exist. */
      const save = (id: string, patch: JobPatch): Effect.Effect<JobRecord> =>
        repository.update(id, patch).pipe(
          Effect.orDie,
          Effect.tap((record) => PubSub.publish(changes, saved(toJob(record)))),
          Effect.uninterruptible,
        );

      /** Adds to a job's log, which is only for reading: a refused entry is let go. */
      const say = (id: string, level: LogLevel, text: string) =>
        repository
          .appendLog(id, {
            at: new Date().toISOString(),
            level,
            text: text.slice(0, LIMITS.logTextLength),
          })
          .pipe(
            Effect.catchDefect((defect) =>
              Effect.logWarning(`Job ${id}: a log entry was not stored (${defectKind(defect)})`),
            ),
            Effect.uninterruptible,
          );
      const runSync = Effect.runSyncWith(yield* Effect.context<never>());

      /** The change that ends a job for good and forgets its cookies. */
      const ending = (state: JobState, patch: JobPatch = {}): JobPatch => ({
        ...patch,
        state,
        speedBps: 0,
        cookies: null,
      });

      const engineRequest = (
        record: Settled<JobRecord | ListedJob>,
        cookies: ReadonlyArray<Cookie>,
        speedLimit: number | null = null,
      ): EngineRequest => ({
        jobId: record.id,
        url: record.url,
        engine: record.engine,
        media: record.media,
        directory: downloadDir,
        fileName: record.fileName,
        referer: record.referer,
        userAgent: record.userAgent,
        cookies,
        speedLimit,
      });

      /**
       * The settings last read, used when storage cannot be read right now. Read
       * once here, before any download starts, so there always are some: a store
       * that cannot be read at startup stops Hoard starting at all.
       */
      let lastSettings = yield* settings.get;
      /**
       * The settings as they are now: the speed limit is read as each download
       * starts or resumes, how many may run as the queue moves on. A storage
       * hiccup must neither fail the download, which would delete its partial
       * file, nor drop a limit the admin set: the last ones read are used, and
       * the next start reads again.
       */
      const currentSettings = settings.get.pipe(
        Effect.map((read) => (lastSettings = read)),
        // Storage failures are defects (see the Settings port), in the store and its fake.
        Effect.catchDefect((defect) =>
          Effect.logWarning(
            `The settings could not be read (${defectKind(defect)}); the last ones read are used`,
          ).pipe(Effect.map(() => lastSettings)),
        ),
      );

      /** The category for a job whose file is named so, unless a person chose one. */
      const categoryFor = (
        record: Pick<JobRecord, "category" | "categoryChosen" | "media">,
        fileName: string | null,
      ) =>
        record.categoryChosen
          ? Effect.succeed(record.category)
          : Effect.map(categories.list, (all) =>
              detectCategory(all, { fileName, media: record.media }),
            );

      /** An `auto` job that was never looked up has no files yet. */
      const discard = (record: JobRecord | ListedJob) =>
        isSettled(record) ? engine.discard(engineRequest(record, [])) : Effect.void;

      /** Applies the SSRF rule to the URL about to be downloaded. */
      const checkHost = (url: string) =>
        Effect.promise(() => guard.check(new URL(url).hostname)).pipe(
          Effect.flatMap((verdict) => {
            if (verdict.status === "allowed") return Effect.void;
            return Effect.fail(
              verdict.status === "refused"
                ? new EngineError({ reason: verdict.reason })
                : new HostUnresolved({ reason: verdict.reason }),
            );
          }),
        );

      /** What an engine's snapshot changes in a job. */
      const progressPatch = ({
        phase,
        fileName,
        sizeBytes,
        doneBytes,
        speedBps,
      }: EngineProgress) => ({
        ...(phase === undefined ? {} : { state: phase }),
        doneBytes,
        speedBps,
        ...(fileName === null ? {} : { fileName }),
        ...(sizeBytes === null ? {} : { sizeBytes }),
      });

      /** A failure here must keep the files, like a refused publish. */
      const unpublishable = () =>
        Effect.fail(
          new PublishFailed({ reason: "Could not save the file to the download folder" }),
        );

      const isComplete = (record: JobRecord | ListedJob) =>
        isSettled(record)
          ? engine.completed(engineRequest(record, [])).pipe(Effect.catchCause(unpublishable))
          : Effect.succeed(false);

      /**
       * The engine an `auto` job gets: its address is looked up as the job
       * starts, and a page with media goes to yt-dlp with the default choice,
       * anything else to aria2. An address yt-dlp knows nothing about, or a
       * yt-dlp that cannot start, means a file, as before there was a choice;
       * any other failure of the lookup fails the job with its reason. Stored
       * on the job, so a pause, a resume or a restart keeps it.
       */
      const settleEngine = (record: JobRecord, cookies: ReadonlyArray<Cookie>) =>
        lookup
          .resolve({
            url: record.url,
            ...(record.referer === null ? {} : { referer: record.referer }),
            ...(record.userAgent === null ? {} : { userAgent: record.userAgent }),
            cookies,
          })
          .pipe(
            Effect.map(({ engine: found }) => found),
            Effect.catchTags({
              LookupFailed: (failure) =>
                failure.kind === "unsupported" || failure.kind === "unavailable"
                  ? Effect.succeed<Engine>("aria2")
                  : Effect.fail(new EngineError({ reason: failure.reason })),
              UrlRefused: ({ reason }) => Effect.fail(new EngineError({ reason })),
            }),
            Effect.flatMap((found) =>
              Effect.gen(function* () {
                const media = found === "ytdlp" ? DEFAULT_MEDIA : null;
                // As it is now: a category may have been chosen during the lookup.
                const now = yield* Effect.orDie(find(record.id));
                const saved = yield* save(record.id, {
                  engine: found,
                  media,
                  category: yield* categoryFor({ ...now, media }, nameHint(record)),
                  state: found === "ytdlp" ? "resolving" : "downloading",
                });
                yield* say(
                  record.id,
                  "info",
                  found === "ytdlp"
                    ? "The address is a page with media: yt-dlp downloads it"
                    : "The address is a file: aria2 downloads it",
                );
                return { ...saved, engine: found } satisfies Settled<JobRecord>;
              }),
            ),
          );

      /** Transfers a job, and tells `onSettled` the engine of an `auto` one once it has one. */
      const transfer = (record: JobRecord, onSettled: (settled: Settled<JobRecord>) => void) =>
        Effect.gen(function* () {
          if (isSettled(record) && (yield* isComplete(record))) return record;
          yield* checkHost(record.url).pipe(
            Effect.retry({
              schedule: Schedule.exponential(options.resolveRetryMillis ?? 1000),
              times: 4,
              while: (error) => error._tag === "HostUnresolved",
            }),
          );
          const cookies = record.cookies ? yield* cipher.open(record.id, record.cookies) : [];
          let settled: Settled<JobRecord>;
          if (isSettled(record)) settled = record;
          else {
            settled = yield* settleEngine(record, cookies);
            onSettled(settled);
          }
          const { downloadSpeedLimit: speedLimit } = yield* currentSettings;
          // The name its category was last told from: the engine may find a better one.
          let sortedBy: string | null = null;
          let phase: EnginePhase = "resolving";
          /** Logs a new part of the work, and the name the engine found. */
          const logProgress = (progress: EngineProgress) =>
            Effect.gen(function* () {
              const { fileName, phase: next } = progress;
              if (fileName !== null && fileName !== (sortedBy ?? settled.fileName)) {
                yield* say(record.id, "info", `Named ${fileName}`);
              }
              if (next === undefined || next === phase) return;
              phase = next;
              const text = PHASE_ENTRY[next];
              if (text !== null) yield* say(record.id, "info", text);
            });
          /** The category, when a snapshot names the file anew. Asked afresh: one may be chosen meanwhile. */
          const recategorized = ({ fileName }: EngineProgress) =>
            Effect.gen(function* () {
              if (fileName === null || fileName === sortedBy) return {};
              return {
                category: yield* categoryFor(yield* Effect.orDie(find(record.id)), fileName),
              };
            });
          const note: Note = (level, text) => runSync(say(record.id, level, text));
          yield* engine.download(engineRequest(settled, cookies, speedLimit), note).pipe(
            Stream.runForEach((progress) =>
              // A snapshot is only for display. If storage refuses it, the bytes
              // are safe and the next snapshot replaces it, so the download goes on.
              recategorized(progress).pipe(
                Effect.flatMap((sorted) =>
                  save(record.id, { ...progressPatch(progress), ...sorted }),
                ),
                Effect.tap(() => logProgress(progress)),
                // Only once it is stored, so the next snapshot tries a refused one again.
                Effect.tap(() => Effect.sync(() => (sortedBy = progress.fileName ?? sortedBy))),
                Effect.catchDefect(() =>
                  Effect.logWarning(`Job ${record.id}: a progress update was not stored`),
                ),
              ),
            ),
            // Kept like a refused publish: paused, with its files and cookies.
            Effect.catchTag("ResumableFailure", ({ reason }) =>
              Effect.fail(new PublishFailed({ reason })),
            ),
          );
          return settled;
        });

      /** Writes how a job ended, then drops what the engine kept for a done one. */
      const writeOutcome = (id: string, patch: JobPatch) =>
        save(id, patch).pipe(
          Effect.tap(() => {
            const entry = outcomeEntry(patch);
            return entry === null ? Effect.void : say(id, ...entry);
          }),
          Effect.tap((record) => {
            unrecorded.delete(id);
            if (record.state !== "done") return Effect.void;
            return discard(record).pipe(
              Effect.catchCause(() => Effect.logError(`Job ${id}: could not tidy up`)),
            );
          }),
        );

      /**
       * Records how a run ended. If storage refuses, the outcome is kept and the
       * scheduler writes it later.
       */
      const recordOutcome = (id: string, patch: JobPatch) =>
        writeOutcome(id, patch).pipe(
          Effect.catchCause(() => {
            unrecorded.set(id, patch);
            return Effect.logError(`Job ${id}: its outcome could not be recorded yet`);
          }),
        );

      /** Writes an outcome that is still owed, before anything else changes the job. */
      const flush = (id: string) =>
        Effect.gen(function* () {
          const patch = unrecorded.get(id);
          if (patch === undefined) return;
          const { category } = patch;
          // Its category may have been deleted since; its file is where it was put all the same.
          const gone =
            category !== undefined &&
            !(yield* categories.list).some((known) => known.id === category);
          yield* writeOutcome(id, gone ? { ...patch, category: OTHER } : patch);
        });

      /** Puts a finished transfer into the download folder. */
      const publish = (record: Settled<JobRecord | ListedJob>) =>
        Effect.gen(function* () {
          // As it is now: its category may have been chosen while it ran.
          const now = yield* find(record.id);
          const all = yield* categories.list;
          const { sortIntoFolders } = yield* currentSettings;
          const categoryOf = (fileName: string) =>
            now.categoryChosen
              ? now.category
              : detectCategory(all, { fileName, media: record.media });
          const file = yield* engine.publish(engineRequest(record, []), (fileName) =>
            sortIntoFolders
              ? (all.find(({ id }) => id === categoryOf(fileName))?.folder ?? "")
              : "",
          );
          return { ...file, category: categoryOf(file.fileName) };
        }).pipe(Effect.catchCause(unpublishable));

      const recordPublished = (
        id: string,
        { sizeBytes, ...file }: PublishedFile & Pick<Job, "category">,
      ) =>
        recordOutcome(
          id,
          ending("done", { ...file, sizeBytes, doneBytes: sizeBytes, error: null }),
        );

      /** The bytes are kept: resuming tries to publish them again. */
      const recordUnpublished = (id: string, { reason }: PublishFailed) =>
        recordOutcome(id, { state: "paused", speedBps: 0, error: reason });

      /** Records how a download ended. An interrupted one is not ours to record. */
      const settle = (
        record: JobRecord,
        exit: Exit.Exit<
          PublishedFile & Pick<Job, "category">,
          EngineError | HostUnresolved | CookiesUnreadable | PublishFailed
        >,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return;
          if (Exit.isSuccess(exit)) {
            return yield* recordPublished(record.id, exit.value);
          }
          const failure = Exit.findErrorOption(exit);
          if (Option.isSome(failure) && failure.value._tag === "PublishFailed") {
            return yield* recordUnpublished(record.id, failure.value);
          }
          let reason = "Unexpected error";
          if (Option.isSome(failure)) {
            reason =
              failure.value._tag === "CookiesUnreadable"
                ? "The stored cookies cannot be decrypted; was the secret changed?"
                : failure.value.reason;
          } else {
            // Messages of defects can quote stored values, so log only the kind.
            yield* Effect.logError(
              `Job ${record.id} failed: ${defectKind(Cause.squash(exit.cause))}`,
            );
          }
          yield* discard(record).pipe(
            Effect.catchCause(() =>
              Effect.logError(`Job ${record.id}: could not delete its partial files`),
            ),
          );
          yield* recordOutcome(record.id, ending("failed", { error: reason }));
        }).pipe(
          // The slot is freed even if recording the outcome failed.
          Effect.ensuring(
            Effect.suspend(() => {
              if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return Effect.void;
              active.delete(record.id);
              return Queue.offer(wake, undefined);
            }),
          ),
        );

      // Only the transfer can be interrupted. Publishing and recording the outcome
      // cannot, so a pause or remove never hides a file that is already in place.
      const run = (record: JobRecord) =>
        Effect.suspend(() => {
          // An `auto` job names its engine once looked up; what follows uses that one.
          let current: JobRecord = record;
          return Effect.uninterruptibleMask((restore) =>
            restore(transfer(record, (settled) => (current = settled))).pipe(
              Effect.flatMap(publish),
              Effect.exit,
              Effect.flatMap((exit) => settle(current, exit)),
            ),
          );
        });

      /** Runs a job that is recorded as downloading, in a slot of its own. */
      const startRun = (record: JobRecord) =>
        Effect.gen(function* () {
          const slot: Slot = {};
          active.set(record.id, slot);
          slot.fiber = yield* Effect.forkIn(run(record), scope);
        });

      /** Gives free slots to queued jobs, in the queue's order. */
      const fill = lock.withPermit(
        Effect.gen(function* () {
          for (const id of unrecorded.keys()) yield* flush(id);
          for (const id of stranded) {
            const record = yield* repository.find(id);
            if (Option.isSome(record) && isRunning(record.value.state) && !active.has(id)) {
              yield* save(id, { state: "queued", speedBps: 0 });
              yield* say(id, "warning", "It could not be started again; waiting in the queue");
            }
            stranded.delete(id);
          }
          const { simultaneousDownloads: most } = yield* currentSettings;
          if (active.size >= most) return;
          for (const record of queueOf(yield* repository.list)) {
            if (active.size >= most) return;
            if (active.has(record.id)) continue;
            // A page, or an address of unknown kind, is looked up before its transfer
            // starts; a file's starts at once.
            const state = record.engine === "aria2" ? "downloading" : "resolving";
            const started = yield* save(record.id, { state, error: null });
            yield* say(record.id, "info", "Started");
            yield* startRun(started);
          }
        }),
      );
      const schedule = Queue.offer(wake, undefined);

      /** Stops a running download and waits until the engine has let go. */
      const stop = (id: string) =>
        Effect.suspend(() => {
          const fiber = active.get(id)?.fiber;
          return fiber ? Fiber.interrupt(fiber) : Effect.void;
        }).pipe(Effect.ensuring(Effect.sync(() => active.delete(id))));

      /** Runs a state change alone, then lets the queue move on. */
      const change = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
        lock.withPermit(effect).pipe(Effect.ensuring(schedule), Effect.uninterruptible);

      /**
       * Stops a running download and starts it again in the same slot, so it
       * reads the settings anew and continues its partial file. Whether it did:
       * a download that finished or failed while it was stopped is not started.
       * If anything fails after the stop, the download would stay recorded as
       * downloading with nothing running it, and the scheduler starts only queued
       * jobs: so it is handed to the scheduler to be queued again, and counts as
       * not restarted. Must run under the lock.
       */
      const restart = (id: string) =>
        stop(id).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              yield* flush(id);
              const record = yield* repository.find(id);
              if (Option.isNone(record) || !isRunning(record.value.state)) return false;
              yield* say(id, "info", "Started again, for changed settings or programs");
              // Started again from the beginning: a page is looked up anew.
              yield* startRun(
                record.value.engine !== "aria2"
                  ? yield* save(id, { state: "resolving" })
                  : record.value,
              );
              return true;
            }).pipe(
              Effect.catchCause((cause) => {
                stranded.add(id);
                return Effect.logError(
                  `Job ${id}: could not be restarted (${defectKind(Cause.squash(cause))}); it is queued again`,
                ).pipe(Effect.as(false));
              }),
            ),
          ),
        );

      /**
       * Whether a running job is yt-dlp's; no when it cannot be read. One of unknown kind is
       * only being looked up: its download starts later, with the programs in use then.
       */
      const usesYtDlp = (id: string) =>
        repository.find(id).pipe(
          Effect.map((record) => Option.isSome(record) && record.value.engine === "ytdlp"),
          Effect.catchCause((cause) =>
            Effect.logError(
              `Job ${id}: could not be read (${defectKind(Cause.squash(cause))}); it is not restarted`,
            ).pipe(Effect.as(false)),
          ),
        );

      /**
       * Checks, before anything changes, that a finished job's file may be
       * deleted: one Hoard may not delete (a link, a folder, a name that leads
       * elsewhere) fails the removal and leaves the job as it was.
       */
      const checkFinishedFile = (record: JobRecord) =>
        Effect.sync(() => checkPublishedFile(downloadDir, record)).pipe(
          Effect.flatMap((check) =>
            check.kind === "refused"
              ? Effect.fail(new FileRefused({ reason: check.reason }))
              : Effect.void,
          ),
        );

      /**
       * Deletes a finished job's file by its stored name, only inside the download
       * folder, once its job is gone. A file that is gone already is `missing`.
       * Names are unique per job: the publisher gives a later download of the
       * same name a counter, `name (1).ext`. The job is removed first so that no
       * job ever points at a name that is free again, which a later download could
       * take. A file that cannot be deleted now is kept, and the log says why.
       */
      const deleteFinishedFile = (record: JobRecord) =>
        Effect.sync(() => deletePublishedFile(downloadDir, record)).pipe(
          Effect.flatMap((outcome): Effect.Effect<RemovedFile> =>
            outcome.kind === "refused"
              ? Effect.logWarning(`The file was kept: ${outcome.reason}`).pipe(Effect.as("kept"))
              : Effect.succeed(outcome.kind),
          ),
          Effect.catchDefect((defect) =>
            Effect.logWarning(
              `The file could not be deleted (${defectKind(defect)}); it was kept`,
            ).pipe(Effect.as<RemovedFile>("kept")),
          ),
        );

      /** The category named so, if there is one. */
      const findCategory = (id: string) =>
        Effect.flatMap(categories.list, (all) => {
          const found = all.find((category) => category.id === id);
          return found ? Effect.succeed(found) : Effect.fail(new CategoryNotFound({ id }));
        });

      /** The job, if its state allows the change. */
      const findIn = (id: string, allowed: (state: JobState) => boolean) =>
        find(id).pipe(
          Effect.filterOrFail(
            (record) => allowed(record.state),
            (record) => new InvalidJobState({ id, state: record.state }),
          ),
        );

      // A restart: whatever was running is queued again and continues its file.
      for (const record of yield* repository.list) {
        if (isFinished(record.state)) {
          // Held and written by the scheduler if storage refuses it now.
          if (record.hasCookies) yield* recordOutcome(record.id, { cookies: null });
          // Left behind if deleting failed, or Hoard stopped before it did.
          yield* discard(record).pipe(
            Effect.catchCause(() => Effect.logError(`Job ${record.id}: could not tidy up`)),
          );
        } else if (isRunning(record.state)) {
          // Stopped after the last byte: finish it before anything can change it.
          // One job's unreadable files, or a refused write, must not keep the
          // server from starting: the outcome is held and written later.
          yield* isComplete(record).pipe(
            Effect.flatMap((complete) =>
              complete && isSettled(record)
                ? publish(record).pipe(
                    Effect.flatMap((published) => recordPublished(record.id, published)),
                  )
                : recordOutcome(record.id, { state: "queued", speedBps: 0 }),
            ),
            Effect.catch((failure) => recordUnpublished(record.id, failure)),
          );
        }
      }
      // A storage hiccup must not end scheduling for good: wait, then try again.
      const scheduler = Queue.take(wake).pipe(
        Effect.andThen(fill),
        Effect.catchDefect(() =>
          Effect.logError("Could not start queued jobs").pipe(
            Effect.andThen(Effect.sleep(options.storageRetryMillis ?? 5000)),
            Effect.andThen(schedule),
          ),
        ),
        Effect.forever,
      );
      yield* Effect.forkIn(scheduler, scope);
      yield* schedule;

      return {
        // The creator is a label. Nothing here looks it up, checks it or acts
        // when it is revoked or signs out: a job outlives its creator.
        create: (input, { createdBy, createdByKeyId }) =>
          Effect.gen(function* () {
            const url = yield* validate(input);
            const verdict = yield* Effect.promise(() => guard.check(url.hostname));
            if (verdict.status !== "allowed") {
              return yield* new UrlRefused({ reason: verdict.reason });
            }
            if (input.category !== undefined) yield* findCategory(input.category);
            const id = crypto.randomUUID();
            const media =
              input.engine === "ytdlp" ? withoutRepeats(input.media ?? DEFAULT_MEDIA) : null;
            const fileName = input.fileName ? sanitizeFileName(input.fileName) : null;
            const record: JobRecord = {
              id,
              url: url.href,
              engine:
                (input.engine ?? "aria2") === "aria2" && lookup.claims(url.href)
                  ? "auto"
                  : (input.engine ?? "aria2"),
              // An `auto` job gets the default choice when it is settled.
              media,
              fileName,
              state: "queued",
              // Until its file is named, the address says as much as there is to go by.
              category:
                input.category ??
                detectCategory(yield* categories.list, {
                  fileName: nameHint({ fileName, url: url.href }),
                  media,
                }),
              categoryChosen: input.category !== undefined,
              folder: "",
              sizeBytes: null,
              doneBytes: 0,
              speedBps: 0,
              error: null,
              createdAt: new Date().toISOString(),
              referer: originOnly(input.referer),
              userAgent: input.userAgent ?? null,
              cookies: input.cookies.length > 0 ? yield* cipher.seal(id, input.cookies) : null,
              createdBy,
              createdByKeyId,
              // Its place is taken under the lock, below.
              queuePosition: 0,
            };
            return yield* change(
              Effect.gen(function* () {
                // Counted under the lock, so concurrent requests can't pass the cap.
                const all = yield* repository.list;
                const unfinished = all.filter((job) => !isFinished(job.state));
                if (unfinished.length >= LIMITS.unfinishedJobs) {
                  return yield* new UrlRefused({ reason: "Too many unfinished jobs" });
                }
                const placed = { ...record, queuePosition: lastPlace(all) };
                yield* repository.insert(placed);
                yield* say(id, "info", "Added to the queue");
                yield* PubSub.publish(changes, saved(toJob(placed)));
                return toJob(placed);
              }),
            );
          }),

        get: (id) => find(id).pipe(Effect.map(toJob)),

        log: (id) => find(id).pipe(Effect.andThen(repository.log(id))),

        list: repository.list.pipe(Effect.map((records) => records.map(toJob).reverse())),

        pause: (id) =>
          change(
            Effect.gen(function* () {
              const pausable = (state: JobState) => !isFinished(state) && state !== "paused";
              yield* findIn(id, pausable);
              yield* stop(id);
              // It may have finished while it was being stopped.
              yield* flush(id);
              yield* findIn(id, pausable);
              const paused = yield* save(id, { state: "paused", speedBps: 0 });
              yield* say(id, "info", "Paused");
              return toJob(paused);
            }),
          ),

        resume: (id) =>
          change(
            Effect.gen(function* () {
              yield* findIn(id, (state) => state === "paused");
              // To the end of the queue: it does not jump over jobs that kept waiting.
              const queuePosition = lastPlace(yield* repository.list);
              const resumed = yield* save(id, { state: "queued", error: null, queuePosition });
              yield* say(id, "info", "Resumed; waiting in the queue");
              return toJob(resumed);
            }),
          ),

        move: (id, before) =>
          change(
            Effect.gen(function* () {
              let job = toJob(yield* findIn(id, (state) => state === "queued"));
              const target = before === null ? null : yield* find(before);
              const records = yield* repository.list;
              const moved = placesAfterMove(records, id, target);
              if (moved.length === 0) return job;
              yield* repository.reorder(moved);
              // Every job whose place changed is told, not only the one that was moved. Nothing is
              // read again: the move is done, so it must not fail from here on.
              const places = new Map(moved.map((place) => [place.id, place.queuePosition]));
              for (const record of records) {
                const queuePosition = places.get(record.id);
                if (queuePosition === undefined) continue;
                const changed = toJob({ ...record, queuePosition });
                if (record.id === id) job = changed;
                yield* PubSub.publish(changes, saved(changed));
              }
              return job;
            }),
          ),

        setCategory: (id, category) =>
          change(
            Effect.gen(function* () {
              yield* flush(id);
              const record = yield* find(id);
              const { folder, name } = yield* findCategory(category);
              const chosen = { category, categoryChosen: true };
              const { sortIntoFolders } = yield* currentSettings;
              const choose = save(id, chosen).pipe(
                Effect.tap(() => say(id, "info", `Category set to ${name}`)),
                Effect.map(toJob),
              );
              if (record.state !== "done" || !sortIntoFolders || folder === record.folder) {
                return yield* choose;
              }
              const move = yield* Effect.try({
                try: () => movePublishedFile(downloadDir, record, folder),
                catch: () =>
                  new FileRefused({
                    reason: `Could not move the file to ${folder === "" ? "the download folder" : `the folder ${folder}`}`,
                  }),
              });
              if (move.kind === "refused") return yield* new FileRefused({ reason: move.reason });
              if (move.kind === "missing") return yield* choose;
              const placed = { folder, fileName: move.fileName };
              const moved = yield* save(id, { ...chosen, ...placed }).pipe(
                // The job still says where the file was, so back it goes, under the name it had.
                Effect.onError(() =>
                  Effect.try(() =>
                    movePublishedFile(downloadDir, placed, record.folder, record.fileName),
                  ).pipe(
                    Effect.catch(() =>
                      Effect.logError(`Job ${id}: its file could not be moved back`),
                    ),
                  ),
                ),
              );
              const place = folder === "" ? move.fileName : `${folder}/${move.fileName}`;
              yield* say(id, "info", `Category set to ${name}; the file is now ${place}`);
              return toJob(moved);
            }),
          ),

        settingsChanged: Effect.asVoid(schedule),

        remove: (id, { deleteFile }) =>
          change(
            Effect.gen(function* () {
              yield* find(id);
              yield* stop(id);
              // It may have finished while it was being stopped: then it counts as
              // finished, and its file is kept or deleted as asked.
              yield* flush(id);
              const record = yield* find(id);
              const finished = record.state === "done";
              if (finished && deleteFile) {
                // First: a refused file leaves the job as it was.
                yield* checkFinishedFile(record);
              } else if (!isFinished(record.state) && record.state !== "paused") {
                // Recorded as stopped before anything is deleted: if deleting fails, or
                // Hoard stops here, the job stays and can be removed again.
                yield* save(id, { state: "paused", speedBps: 0 });
              }
              // Partial files and the note under .hoard; never a published file. The
              // record goes last, so nothing is left behind that no job points to.
              yield* discard(record);
              yield* repository.remove(id);
              unrecorded.delete(id);
              yield* PubSub.publish(changes, { _tag: "Removed", id });
              // The published file last, after its job is gone (see deleteFinishedFile).
              const file: RemovedFile = !finished
                ? "partial-deleted"
                : deleteFile
                  ? yield* deleteFinishedFile(record)
                  : "kept";
              return { removed: true, file } as const;
            }),
          ),

        restartRunning: (which) =>
          change(
            Effect.suspend(() =>
              Effect.forEach(
                [...active.keys()],
                (id) =>
                  which === "all"
                    ? restart(id)
                    : Effect.flatMap(usesYtDlp(id), (uses) =>
                        uses ? restart(id) : Effect.succeed(false),
                      ),
                { concurrency: "unbounded" },
              ),
            ).pipe(Effect.map((restarted) => restarted.filter(Boolean).length)),
          ),

        watch: (id) =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Under the lock, so no state change falls between the two steps.
              const [subscription, record] = yield* lock.withPermit(
                Effect.all([PubSub.subscribe(changes), find(id)]),
              );
              return Stream.succeed(toJob(record)).pipe(
                Stream.concat(
                  Stream.fromSubscription(subscription).pipe(
                    Stream.filter((next) =>
                      next._tag === "Saved" ? next.job.id === id : next.id === id,
                    ),
                    // A removed job has nothing more to tell.
                    Stream.takeWhile((next): next is Saved => next._tag === "Saved"),
                    Stream.map((next) => next.job),
                  ),
                ),
                Stream.takeUntil((job) => isFinished(job.state)),
                // Keeps draining for a client that stops reading; old snapshots
                // are dropped, the latest one (and so the final one) is kept.
                Stream.buffer({ capacity: 16, strategy: "sliding" }),
              );
            }),
          ),
      };
    }),
  );
