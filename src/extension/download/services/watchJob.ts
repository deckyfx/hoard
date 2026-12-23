import { Effect, Schedule, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import type { ApiError } from "../../../domain/ApiError.ts";
import { isFinished, Job } from "../../../domain/Job.ts";
import type { JobsApi } from "./JobsApi.ts";

/** A job and how the window is learning about it. */
export const Following = Schema.TaggedStruct("Following", {
  job: Job,
  /** `null` while live events work, otherwise why the window asks every second. */
  polling: Schema.NullOr(Schema.String),
});

/**
 * The job is gone from the server: removed from the dashboard, this window or
 * another one. `job` is the job as last seen, live or by polling, or `null`
 * when the window never saw it.
 */
export const Removed = Schema.TaggedStruct("Removed", { job: Schema.NullOr(Job) });

/** What the window knows about the job it follows. */
export const Watched = Schema.Union([Following, Removed]);

/** Decoded form of {@link Watched}. */
export type Watched = typeof Watched.Type;

/** A job seen, and how. */
export const following = (job: Job, polling: string | null): Watched =>
  Following.make({ job, polling });

/** Failures that may pass: no connection, or the server struggling. */
const isTransient = (error: ApiError): boolean => error.status === 0 || error.status >= 500;

/** The server's answer for a job that no longer exists. */
const isGone = (error: ApiError): boolean => error.status === 404;

const EVERY_SECOND = Schedule.spaced("1 second");

/** The job as last seen, live or by polling; `null` until it has been seen. */
interface LastSeen {
  job: Job | null;
}

/**
 * Asks for the job every second until it is finished or gone. Keeps trying,
 * with the last value marked as stale, while the server can't be reached.
 * Every answer is saved as the last seen job, so a removal ends on the job as
 * last polled.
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
      Effect.map((job) => {
        last.job = job;
        return following(job, reason);
      }),
      Effect.catchIf(isGone, () => Effect.succeed(Removed.make({ job: last.job }))),
    ),
    EVERY_SECOND,
  ).pipe(
    Stream.takeUntil((watched) => watched._tag === "Removed" || isFinished(watched.job.state)),
  );

/**
 * Follows a job until it is finished or removed: live events while they
 * work, then polling, which says why it took over. The server ends the live
 * stream when the job is removed, so polling is what finds it gone.
 */
export const watchJob = (api: JobsApi["Service"], id: string): Stream.Stream<Watched, ApiError> =>
  Stream.suspend(() => {
    const last: LastSeen = { job: null };
    let reason = "The live connection closed";
    const live = api.events(id).pipe(
      Stream.map((job): Watched => {
        last.job = job;
        return following(job, null);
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
