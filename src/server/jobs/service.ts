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

import {
  type Cookie,
  type CreateJob,
  FileRefused,
  InvalidJobState,
  isFinished,
  type Job,
  JobNotFound,
  type JobState,
  LIMITS,
  type RemovedFile,
  UrlRefused,
} from "../../domain/Job.ts";
import {
  DownloadEngine,
  EngineError,
  type EngineProgress,
  type EngineRequest,
} from "../ports/DownloadEngine.ts";
import {
  type JobPatch,
  type JobRecord,
  JobRepository,
  type ListedJob,
} from "../ports/JobRepository.ts";
import { Jobs } from "../ports/Jobs.ts";
import { Settings } from "../ports/Settings.ts";
import { type CookiesUnreadable, makeCookieCipher } from "./cookieCipher.ts";
import { sanitizeFileName } from "./fileName.ts";
import { HostGuard } from "./hostGuard.ts";
import { deletePublishedFile, type FileIdentity, identifyPublishedFile } from "./publishedFile.ts";

/** Settings of the job core itself. */
export interface JobCoreOptions {
  readonly downloadDir: string;
  readonly secret: string;
  readonly concurrency: number;
  /** First wait before a host that did not resolve is tried again. */
  readonly resolveRetryMillis?: number;
  /** Wait before scheduling is tried again after a storage error. */
  readonly storageRetryMillis?: number;
}

/** A host that did not resolve may resolve later, so starting retries it. */
class HostUnresolved extends Schema.TaggedError<HostUnresolved>()("HostUnresolved", {
  reason: Schema.String,
}) {}

/** The bytes are here, but they could not be moved into the download folder. */
class PublishFailed extends Schema.TaggedError<PublishFailed>()("PublishFailed", {
  reason: Schema.String,
}) {}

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
  fileName: record.fileName,
  state: record.state,
  tags: record.tags,
  sizeBytes: record.sizeBytes,
  doneBytes: record.doneBytes,
  speedBps: record.speedBps,
  error: record.error,
  createdAt: record.createdAt,
  createdBy: record.createdBy,
  createdByKeyId: record.createdByKeyId,
});

/**
 * The kind of a defect, safe to log: its message can quote stored values, such
 * as a URL or cookie, so only the error's class name is used.
 */
const defectKind = (defect: unknown): string => (defect instanceof Error ? defect.name : "defect");

/** The identity columns of a job that has published nothing yet. */
const NOTHING_PUBLISHED = {
  publishedDev: null,
  publishedIno: null,
  publishedSize: null,
  publishedMtimeMs: null,
} satisfies Pick<JobRecord, "publishedDev" | "publishedIno" | "publishedSize" | "publishedMtimeMs">;

/** States in which a job was running when the server stopped. */
const INTERRUPTED: ReadonlyArray<JobState> = ["downloading", "resolving", "post-processing"];

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Only the origin of a referer. The downloader sends it to every redirect hop,
 * so a path or query token would reach other hosts.
 */
const originOnly = (referer: string | undefined): string | null => {
  const url = referer ? URL.parse(referer) : null;
  return url && (url.protocol === "http:" || url.protocol === "https:") ? `${url.origin}/` : null;
};

/** Rejects input that could add a line to aria2's input or cookie file. */
const validate = (input: CreateJob): Effect.Effect<URL, UrlRefused> => {
  const refuse = (reason: string) => Effect.fail(new UrlRefused({ reason }));
  const values = [
    input.url,
    input.referer ?? "",
    input.userAgent ?? "",
    ...input.cookies.flatMap((cookie) => [cookie.domain, cookie.path, cookie.name, cookie.value]),
  ];
  if (values.some((value) => CONTROL.test(value))) {
    return refuse("The request contains control characters");
  }
  const url = URL.parse(input.url);
  if (!url) return refuse("Not a valid URL");
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return refuse("Only http and https URLs can be downloaded");
  }
  // The job's URL is stored and shown to clients as it is.
  if (url.username || url.password)
    return refuse("The URL must not contain a user name or password");
  return Effect.succeed(url);
};

/**
 * The job core: state changes, the concurrency limit, restart recovery, cookie
 * encryption and progress events, over any {@link DownloadEngine}.
 */
export const jobCoreLayer = (
  options: JobCoreOptions,
): Layer.Layer<Jobs, never, JobRepository | DownloadEngine | HostGuard | Settings> =>
  Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const repository = yield* JobRepository;
      const engine = yield* DownloadEngine;
      const guard = yield* HostGuard;
      const settings = yield* Settings;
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

      /** The change that ends a job for good and forgets its cookies. */
      const ending = (state: JobState, patch: JobPatch = {}): JobPatch => ({
        ...patch,
        state,
        speedBps: 0,
        cookies: null,
      });

      const engineRequest = (
        record: JobRecord | ListedJob,
        cookies: ReadonlyArray<Cookie>,
        speedLimit: number | null = null,
      ): EngineRequest => ({
        jobId: record.id,
        url: record.url,
        directory: downloadDir,
        fileName: record.fileName,
        referer: record.referer,
        userAgent: record.userAgent,
        cookies,
        speedLimit,
      });

      /** The limit last read, used when storage cannot be read right now. */
      let lastSpeedLimit: number | null = null;
      /**
       * The speed limit as it is set now, read as each download starts or
       * resumes. A storage hiccup must neither fail the download, which would
       * delete its partial file, nor drop a limit the admin set: the last one
       * read is used, and the next start reads again.
       */
      const currentSpeedLimit = settings.get.pipe(
        Effect.map(({ downloadSpeedLimit }) => (lastSpeedLimit = downloadSpeedLimit)),
        // Storage failures are defects (see the Settings port), in the store and its fake.
        Effect.catchDefect((defect) =>
          Effect.logWarning(
            `The speed limit could not be read (${defectKind(defect)}); the last one read is used`,
          ).pipe(Effect.as(lastSpeedLimit)),
        ),
      );

      const discard = (record: JobRecord | ListedJob) => engine.discard(engineRequest(record, []));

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
      const progressPatch = ({ fileName, sizeBytes, doneBytes, speedBps }: EngineProgress) => ({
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
        engine.completed(engineRequest(record, [])).pipe(Effect.catchCause(unpublishable));

      const transfer = (record: JobRecord) =>
        Effect.gen(function* () {
          if (yield* isComplete(record)) return;
          yield* checkHost(record.url).pipe(
            Effect.retry({
              schedule: Schedule.exponential(options.resolveRetryMillis ?? 1000),
              times: 4,
              while: (error) => error._tag === "HostUnresolved",
            }),
          );
          const cookies = record.cookies ? yield* cipher.open(record.id, record.cookies) : [];
          const speedLimit = yield* currentSpeedLimit;
          yield* engine.download(engineRequest(record, cookies, speedLimit)).pipe(
            Stream.runForEach((progress) =>
              // A snapshot is only for display. If storage refuses it, the bytes
              // are safe and the next snapshot replaces it, so the download goes on.
              save(record.id, progressPatch(progress)).pipe(
                Effect.catchDefect(() =>
                  Effect.logWarning(`Job ${record.id}: a progress update was not stored`),
                ),
              ),
            ),
          );
        });

      /** Writes how a job ended, then drops what the engine kept for a done one. */
      const writeOutcome = (id: string, patch: JobPatch) =>
        save(id, patch).pipe(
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
        Effect.suspend(() => {
          const patch = unrecorded.get(id);
          return patch ? writeOutcome(id, patch) : Effect.void;
        });

      /** Puts a finished transfer into the download folder. */
      const publish = (record: JobRecord | ListedJob) =>
        engine.publish(engineRequest(record, [])).pipe(Effect.catchCause(unpublishable));

      /**
       * Reads the identity of the file just published, so removing the job later
       * deletes that file and no other that took its name. Not readable: `null`,
       * logged by kind, and the file is then kept when the job is removed.
       */
      const identify = (record: JobRecord | ListedJob, published: EngineProgress) =>
        Effect.try({
          try: () => identifyPublishedFile(downloadDir, published.fileName ?? record.fileName),
          catch: defectKind,
        }).pipe(
          Effect.catch((kind) =>
            Effect.logWarning(
              `Job ${record.id}: its published file could not be read (${kind}); removing the job will keep it`,
            ).pipe(Effect.as(null)),
          ),
        );

      /** The columns that record a published file's identity. */
      const identityPatch = (identity: FileIdentity | null): JobPatch => ({
        publishedDev: identity?.dev ?? null,
        publishedIno: identity?.ino ?? null,
        publishedSize: identity?.size ?? null,
        publishedMtimeMs: identity?.mtimeMs ?? null,
      });

      /** The identity recorded with a job, if all of it was. */
      const recordedIdentity = (record: JobRecord): FileIdentity | null => {
        const { publishedDev, publishedIno, publishedSize, publishedMtimeMs } = record;
        return publishedDev === null ||
          publishedIno === null ||
          publishedSize === null ||
          publishedMtimeMs === null
          ? null
          : {
              dev: publishedDev,
              ino: publishedIno,
              size: publishedSize,
              mtimeMs: publishedMtimeMs,
            };
      };

      /** Records a published file, with its identity, as the job's outcome. */
      const recordPublished = (record: JobRecord | ListedJob, published: EngineProgress) =>
        identify(record, published).pipe(
          Effect.flatMap((identity) =>
            recordOutcome(
              record.id,
              ending("done", {
                ...progressPatch(published),
                ...identityPatch(identity),
                error: null,
              }),
            ),
          ),
        );

      /** The bytes are kept: resuming tries to publish them again. */
      const recordUnpublished = (id: string, { reason }: PublishFailed) =>
        recordOutcome(id, { state: "paused", speedBps: 0, error: reason });

      /** Records how a download ended. An interrupted one is not ours to record. */
      const settle = (
        record: JobRecord,
        exit: Exit.Exit<
          EngineProgress,
          EngineError | HostUnresolved | CookiesUnreadable | PublishFailed
        >,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return;
          if (Exit.isSuccess(exit)) {
            return yield* recordPublished(record, exit.value);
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
      // cannot, so a pause or cancel never hides a file that is already in place.
      const run = (record: JobRecord) =>
        Effect.uninterruptibleMask((restore) =>
          restore(transfer(record)).pipe(
            Effect.andThen(publish(record)),
            Effect.exit,
            Effect.flatMap((exit) => settle(record, exit)),
          ),
        );

      /** Runs a job that is recorded as downloading, in a slot of its own. */
      const startRun = (record: JobRecord) =>
        Effect.gen(function* () {
          const slot: Slot = {};
          active.set(record.id, slot);
          slot.fiber = yield* Effect.forkIn(run(record), scope);
        });

      /** Gives free slots to queued jobs, oldest first. */
      const fill = lock.withPermit(
        Effect.gen(function* () {
          for (const id of unrecorded.keys()) yield* flush(id);
          for (const id of stranded) {
            const record = yield* repository.find(id);
            if (Option.isSome(record) && record.value.state === "downloading" && !active.has(id)) {
              yield* save(id, { state: "queued", speedBps: 0 });
            }
            stranded.delete(id);
          }
          if (active.size >= options.concurrency) return;
          for (const record of yield* repository.list) {
            if (active.size >= options.concurrency) return;
            if (record.state !== "queued" || active.has(record.id)) continue;
            yield* startRun(yield* save(record.id, { state: "downloading", error: null }));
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
              if (Option.isNone(record) || record.value.state !== "downloading") return false;
              yield* startRun(record.value);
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
       * Deletes a finished job's file, only inside the download folder and only if
       * it is still the file the job published, by its recorded identity: a name
       * alone is no proof (see {@link deletePublishedFile}), so any other file
       * under it, or any file of a job with no recorded identity, is `kept`. A
       * file that is gone already is `missing`; one Hoard may not delete fails
       * the removal before anything changes.
       */
      const deleteFinishedFile = (record: JobRecord) =>
        Effect.sync(() =>
          deletePublishedFile(downloadDir, record.fileName, recordedIdentity(record)),
        ).pipe(
          Effect.flatMap((outcome): Effect.Effect<RemovedFile, FileRefused> =>
            outcome.kind === "refused"
              ? Effect.fail(new FileRefused({ reason: outcome.reason }))
              : Effect.succeed(outcome.kind),
          ),
        );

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
        } else if (INTERRUPTED.includes(record.state)) {
          // Stopped after the last byte: finish it before anything can change it.
          // One job's unreadable files, or a refused write, must not keep the
          // server from starting: the outcome is held and written later.
          yield* isComplete(record).pipe(
            Effect.flatMap((complete) =>
              complete
                ? publish(record).pipe(
                    Effect.flatMap((published) => recordPublished(record, published)),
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
            const id = crypto.randomUUID();
            const record: JobRecord = {
              id,
              url: url.href,
              fileName: input.fileName ? sanitizeFileName(input.fileName) : null,
              state: "queued",
              tags: [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))],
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
              ...NOTHING_PUBLISHED,
            };
            yield* change(
              Effect.gen(function* () {
                // Counted under the lock, so concurrent requests can't pass the cap.
                const unfinished = (yield* repository.list).filter((job) => !isFinished(job.state));
                if (unfinished.length >= LIMITS.unfinishedJobs) {
                  return yield* new UrlRefused({ reason: "Too many unfinished jobs" });
                }
                yield* repository.insert(record);
                yield* PubSub.publish(changes, saved(toJob(record)));
              }),
            );
            return toJob(record);
          }),

        get: (id) => find(id).pipe(Effect.map(toJob)),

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
              return toJob(yield* save(id, { state: "paused", speedBps: 0 }));
            }),
          ),

        resume: (id) =>
          change(
            findIn(id, (state) => state === "paused").pipe(
              Effect.andThen(save(id, { state: "queued", error: null })),
              Effect.map(toJob),
            ),
          ),

        cancel: (id) =>
          change(
            Effect.gen(function* () {
              const cancellable = (state: JobState) => !isFinished(state);
              yield* findIn(id, cancellable);
              yield* stop(id);
              yield* flush(id);
              const record = yield* findIn(id, cancellable);
              // Recorded as stopped before anything is deleted: if deleting fails,
              // or Hoard stops here, the job stays put and can be cancelled again.
              yield* save(id, { state: "paused", speedBps: 0 });
              // Files before the final state: a crash must not leave them orphaned.
              yield* discard(record);
              return toJob(yield* save(id, ending("cancelled")));
            }),
          ),

        remove: (id, { deleteFile }) =>
          change(
            Effect.gen(function* () {
              yield* find(id);
              yield* stop(id);
              // It may have finished while it was being stopped: then it counts as
              // finished, and its file is kept or deleted as asked.
              yield* flush(id);
              const record = yield* find(id);
              let file: RemovedFile = "partial-deleted";
              if (record.state === "done") {
                // First: a refused file leaves the job as it was. A file that is not
                // the one this job published, by identity, is kept.
                file = deleteFile ? yield* deleteFinishedFile(record) : "kept";
              } else if (!isFinished(record.state) && record.state !== "paused") {
                // Recorded as stopped before anything is deleted, as a cancel is: if
                // deleting fails, or Hoard stops here, the job stays and can be removed again.
                yield* save(id, { state: "paused", speedBps: 0 });
              }
              // Partial files and the note under .hoard; never a published file. The
              // record goes last, so nothing is left behind that no job points to.
              yield* discard(record);
              yield* repository.remove(id);
              unrecorded.delete(id);
              yield* PubSub.publish(changes, { _tag: "Removed", id });
              return { removed: true, file } as const;
            }),
          ),

        restartRunning: change(
          Effect.suspend(() =>
            Effect.forEach([...active.keys()], restart, { concurrency: "unbounded" }),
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
