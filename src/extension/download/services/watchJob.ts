import { Effect, Schedule, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import type { ApiError } from "../../../domain/ApiError.ts";
import { isFinished, Job } from "../../../domain/Job.ts";
import type { JobsApi } from "./JobsApi.ts";

/** A job and how the window is learning about it. */
export const Watched = Schema.Struct({
  job: Job,
  /** `null` while live events work, otherwise why the window asks every second. */
  polling: Schema.NullOr(Schema.String),
});

/** Decoded form of {@link Watched}. */
export type Watched = typeof Watched.Type;

/** Failures that may pass: no connection, or the server struggling. */
const isTransient = (error: ApiError): boolean => error.status === 0 || error.status >= 500;

const EVERY_SECOND = Schedule.spaced("1 second");

/**
 * Asks for the job every second until it is finished. Keeps trying, with the
 * last value marked as stale, while the server can't be reached.
 */
const poll = (
  api: JobsApi["Service"],
  id: string,
  reason: string,
): Stream.Stream<Watched, ApiError> =>
  Stream.fromEffectSchedule(
    api.get(id).pipe(
      Effect.tapError((error) => (isTransient(error) ? Query.reconnecting : Effect.void)),
      Effect.retry({ while: isTransient, schedule: EVERY_SECOND }),
    ),
    EVERY_SECOND,
  ).pipe(
    Stream.takeUntil((job) => isFinished(job.state)),
    Stream.map((job) => ({ job, polling: reason })),
  );

/**
 * Follows a job until it is finished: live events while they work, then
 * polling, which says why it took over.
 */
export const watchJob = (api: JobsApi["Service"], id: string): Stream.Stream<Watched, ApiError> =>
  Stream.suspend(() => {
    let finished = false;
    let reason = "The live connection closed";
    const live = api.events(id).pipe(
      Stream.map((job): Watched => {
        finished = isFinished(job.state);
        return { job, polling: null };
      }),
      Stream.catch((error) => {
        reason = error.reason;
        return Stream.empty;
      }),
    );
    return Stream.concat(
      live,
      Stream.suspend(() => (finished ? Stream.empty : poll(api, id, reason))),
    );
  });
