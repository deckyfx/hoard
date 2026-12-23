import { Effect, Schedule, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import type { ApiError } from "../../../domain/ApiError.ts";
import { isFinished, Job } from "../../../domain/Job.ts";
import type { JobsApi } from "./JobsApi.ts";

/** A job and how the window is learning about it. */
export const Watched = Schema.Struct({
  /** The job as last seen; once it is removed, as it was just before. */
  job: Job,
  /** `null` while live events work, otherwise why the window asks every second. */
  polling: Schema.NullOr(Schema.String),
  /** The job was removed from Hoard (from the dashboard or this window): it is gone. */
  removed: Schema.Boolean,
});

/** Decoded form of {@link Watched}. */
export type Watched = typeof Watched.Type;

/** Failures that may pass: no connection, or the server struggling. */
const isTransient = (error: ApiError): boolean => error.status === 0 || error.status >= 500;

const EVERY_SECOND = Schedule.spaced("1 second");

/** The job as last seen, live or by polling; `null` until it has been seen. */
interface LastSeen {
  job: Job | null;
}

/**
 * Asks for the job every second until it is finished. Keeps trying, with the
 * last value marked as stale, while the server can't be reached. Every answer
 * is saved as the last seen job. A job that is no longer there (404) after it
 * was seen was removed: the last seen job is the final value.
 */
const poll = (
  api: JobsApi["Service"],
  id: string,
  reason: string,
  last: LastSeen,
): Stream.Stream<Watched, ApiError> =>
  Stream.fromEffectSchedule(
    api.get(id).pipe(
      Effect.tapError((error) => (isTransient(error) ? Query.reconnecting : Effect.void)),
      Effect.retry({ while: isTransient, schedule: EVERY_SECOND }),
    ),
    EVERY_SECOND,
  ).pipe(
    Stream.takeUntil((job) => isFinished(job.state)),
    Stream.map((job): Watched => {
      last.job = job;
      return { job, polling: reason, removed: false };
    }),
    Stream.catch((error) => {
      const seen = last.job;
      return error.status === 404 && seen !== null
        ? Stream.succeed<Watched>({ job: seen, polling: null, removed: true })
        : Stream.fail(error);
    }),
  );

/**
 * Follows a job until it is finished or removed: live events while they work,
 * then polling, which says why it took over. The server ends the live stream
 * when the job is removed, so polling is what finds out.
 */
export const watchJob = (api: JobsApi["Service"], id: string): Stream.Stream<Watched, ApiError> =>
  Stream.suspend(() => {
    const last: LastSeen = { job: null };
    let reason = "The live connection closed";
    const live = api.events(id).pipe(
      Stream.map((job): Watched => {
        last.job = job;
        return { job, polling: null, removed: false };
      }),
      Stream.catch((error) => {
        reason = error.reason;
        return Stream.empty;
      }),
    );
    return Stream.concat(
      live,
      Stream.suspend(() =>
        last.job !== null && isFinished(last.job.state)
          ? Stream.empty
          : poll(api, id, reason, last),
      ),
    );
  });
