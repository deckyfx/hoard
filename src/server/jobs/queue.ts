/** The queue's order, as places on the jobs. Pure, so the job core and the test fakes share it. */
import type { Job } from "../../domain/Job.ts";

/** What of a job the queue reads. */
type Placed = Pick<Job, "id" | "state" | "queuePosition">;

/** The waiting jobs, in the order they start. */
export const queueOf = <J extends Placed>(jobs: ReadonlyArray<J>): ReadonlyArray<J> =>
  jobs.filter((job) => job.state === "queued").sort((a, b) => a.queuePosition - b.queuePosition);

/** A place after every job there is. */
export const lastPlace = (jobs: ReadonlyArray<Pick<Job, "queuePosition">>): number =>
  jobs.reduce((last, job) => Math.max(last, job.queuePosition), 0) + 1;

/**
 * The places that change when the waiting job `id` goes to just before
 * `target`, or to the end for `null`. The waiting jobs share out the places
 * they have now, so no other job's place is taken. A target that has started
 * meanwhile still has its place, so the job goes in front of those after it.
 */
export const placesAfterMove = (
  jobs: ReadonlyArray<Placed>,
  id: string,
  target: Pick<Job, "id" | "queuePosition"> | null,
): ReadonlyArray<Pick<Job, "id" | "queuePosition">> => {
  if (target?.id === id) return [];
  const waiting = queueOf(jobs);
  const others = waiting.map((job) => job.id).filter((each) => each !== id);
  const next =
    target === null
      ? undefined
      : waiting.find((job) => job.id !== id && job.queuePosition >= target.queuePosition);
  const at = next === undefined ? others.length : others.indexOf(next.id);
  return others.toSpliced(at, 0, id).flatMap((each, index) => {
    const place = waiting[index];
    return place === undefined || place.id === each
      ? []
      : [{ id: each, queuePosition: place.queuePosition }];
  });
};
