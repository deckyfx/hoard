/** The queue's order, as places on the jobs. Pure, shared by the server and the dashboard. */
import type { Job } from "./Job.ts";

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
 * Nothing changes when `id` itself no longer waits.
 */
export const placesAfterMove = (
  jobs: ReadonlyArray<Placed>,
  id: string,
  target: Pick<Job, "id" | "queuePosition"> | null,
): ReadonlyArray<Pick<Job, "id" | "queuePosition">> => {
  if (target?.id === id) return [];
  const waiting = queueOf(jobs);
  if (!waiting.some((job) => job.id === id)) return [];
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

/** Where a waiting job can be sent from its menu. */
export type QueueStep = "top" | "up" | "down";

/**
 * The job to go before (`null` for the end) that takes the waiting job `id` one
 * `step`, or `undefined` when it is there already or isn't waiting.
 */
export const beforeForStep = (
  jobs: ReadonlyArray<Placed>,
  id: string,
  step: QueueStep,
): string | null | undefined => {
  const waiting = queueOf(jobs).map((job) => job.id);
  const at = waiting.indexOf(id);
  if (at === -1) return undefined;
  if (step === "down") return at === waiting.length - 1 ? undefined : (waiting[at + 2] ?? null);
  return at === 0 ? undefined : waiting[step === "top" ? 0 : at - 1];
};

/**
 * The job to go before (`null` for the end) that puts the waiting job `id` in
 * the place of `over`, as a drop on it does: after it when coming from above,
 * before it when coming from below. `undefined` when nothing would move.
 */
export const beforeForDrop = (
  jobs: ReadonlyArray<Placed>,
  id: string,
  over: string,
): string | null | undefined => {
  const waiting = queueOf(jobs).map((job) => job.id);
  const from = waiting.indexOf(id);
  const to = waiting.indexOf(over);
  if (from === -1 || to === -1 || from === to) return undefined;
  return from < to ? (waiting[to + 1] ?? null) : over;
};
