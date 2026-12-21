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
  InvalidJobState,
  isFinished,
  type Job,
  JobNotFound,
  type JobState,
  LIMITS,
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
import { type CookiesUnreadable, makeCookieCipher } from "./cookieCipher.ts";
import { sanitizeFileName } from "./fileName.ts";
import { HostGuard } from "./hostGuard.ts";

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
): Layer.Layer<Jobs, never, JobRepository | DownloadEngine | HostGuard> =>
  Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const repository = yield* JobRepository;
      const engine = yield* DownloadEngine;
      const guard = yield* HostGuard;
      const scope = yield* Effect.scope;
      const cipher = yield* makeCookieCipher(options.secret);
      /** Serializes state changes. A running job never takes it. */
      const lock = yield* Semaphore.make(1);
      const changes = yield* PubSub.unbounded<Job>();
      const wake = yield* Queue.sliding<void>(1);
      const active = new Map<string, Slot>();
      /** How jobs ended, where storage has not accepted that yet. */
      const unrecorded = new Map<string, JobPatch>();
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
          Effect.tap((record) => PubSub.publish(changes, toJob(record))),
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
      ): EngineRequest => ({
        jobId: record.id,
        url: record.url,
        directory: downloadDir,
        fileName: record.fileName,
        referer: record.referer,
        userAgent: record.userAgent,
        cookies,
      });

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
          yield* engine.download(engineRequest(record, cookies)).pipe(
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

      const recordPublished = (id: string, published: EngineProgress) =>
        recordOutcome(id, ending("done", { ...progressPatch(published), error: null }));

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
            const defect = Cause.squash(exit.cause);
            yield* Effect.logError(
              `Job ${record.id} failed: ${defect instanceof Error ? defect.name : "defect"}`,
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

      /** Gives free slots to queued jobs, oldest first. */
      const fill = lock.withPermit(
        Effect.gen(function* () {
          for (const id of unrecorded.keys()) yield* flush(id);
          if (active.size >= options.concurrency) return;
          for (const record of yield* repository.list) {
            if (active.size >= options.concurrency) return;
            if (record.state !== "queued" || active.has(record.id)) continue;
            const started = yield* save(record.id, { state: "downloading", error: null });
            const slot: Slot = {};
            active.set(record.id, slot);
            slot.fiber = yield* Effect.forkIn(run(started), scope);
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
            };
            yield* change(
              Effect.gen(function* () {
                // Counted under the lock, so concurrent requests can't pass the cap.
                const unfinished = (yield* repository.list).filter((job) => !isFinished(job.state));
                if (unfinished.length >= LIMITS.unfinishedJobs) {
                  return yield* new UrlRefused({ reason: "Too many unfinished jobs" });
                }
                yield* repository.insert(record);
                yield* PubSub.publish(changes, toJob(record));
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

        watch: (id) =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Under the lock, so no state change falls between the two steps.
              const [subscription, record] = yield* lock.withPermit(
                Effect.all([PubSub.subscribe(changes), find(id)]),
              );
              return Stream.succeed(toJob(record)).pipe(
                Stream.concat(
                  Stream.fromSubscription(subscription).pipe(Stream.filter((job) => job.id === id)),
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
