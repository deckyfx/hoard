import { describe, expect, test } from "bun:test";

import type { JobState } from "./Job.ts";
import { beforeForDrop, beforeForStep, lastPlace, placesAfterMove, queueOf } from "./queue.ts";

const place = (id: string, queuePosition: number, state: JobState = "queued") => ({
  id,
  queuePosition,
  state,
});
/** Waiting: a, b, c, with gaps, between a running job and a paused one. */
const JOBS = [
  place("paused", 6, "paused"),
  place("c", 9),
  place("a", 3),
  place("run", 1, "downloading"),
  place("b", 5),
];
const after = (id: string, before: string | null) => {
  const target = JOBS.find((job) => job.id === before) ?? null;
  const places = new Map(placesAfterMove(JOBS, id, target).map((one) => [one.id, one]));
  return JOBS.map((job) => ({ ...job, ...places.get(job.id) }));
};
const ids = (jobs: ReadonlyArray<{ readonly id: string }>) => jobs.map((job) => job.id).join("");

describe("the queue's order", () => {
  test("is by place, of the waiting jobs only; a new job goes after every place there is", () => {
    expect(ids(queueOf(JOBS))).toBe("abc");
    expect(lastPlace(JOBS)).toBe(10);
    expect(lastPlace([])).toBe(1);
  });

  test("a move hands the waiting jobs' own places out again, and again changes nothing", () => {
    expect(ids(queueOf(after("c", "a")))).toBe("cab");
    expect(ids(queueOf(after("a", null)))).toBe("bca");
    expect(ids(queueOf(after("a", "c")))).toBe("bac");
    expect(
      after("c", "a")
        .map((job) => job.queuePosition)
        .sort(),
    ).toEqual([1, 3, 5, 6, 9]);
    expect(placesAfterMove(JOBS, "a", place("b", 5))).toEqual([]);
    expect(placesAfterMove(JOBS, "a", place("a", 3))).toEqual([]);
  });

  test("a job that no longer waits moves nothing", () => {
    for (const id of ["run", "paused", "gone"]) {
      expect(placesAfterMove(JOBS, id, place("a", 3))).toEqual([]);
      expect(placesAfterMove(JOBS, id, null)).toEqual([]);
    }
  });

  test("before a job that no longer waits is in front of those after it", () => {
    expect(ids(queueOf(after("c", "run")))).toBe("cab");
    expect(ids(queueOf(after("a", "paused")))).toBe("bac");
  });

  test("steps stop at the ends", () => {
    expect(beforeForStep(JOBS, "c", "top")).toBe("a");
    expect(beforeForStep(JOBS, "c", "up")).toBe("b");
    expect(beforeForStep(JOBS, "a", "down")).toBe("c");
    expect(beforeForStep(JOBS, "b", "down")).toBeNull();
    for (const [id, step] of [
      ["a", "top"],
      ["a", "up"],
      ["c", "down"],
      ["run", "top"],
    ] as const) {
      expect(beforeForStep(JOBS, id, step)).toBeUndefined();
    }
  });

  test("a drop takes the place of the row under it, from either side", () => {
    expect(beforeForDrop(JOBS, "c", "a")).toBe("a");
    expect(beforeForDrop(JOBS, "a", "b")).toBe("c");
    expect(beforeForDrop(JOBS, "a", "c")).toBeNull();
    expect(beforeForDrop(JOBS, "a", "a")).toBeUndefined();
    expect(beforeForDrop(JOBS, "a", "run")).toBeUndefined();
    expect(beforeForDrop(JOBS, "gone", "a")).toBeUndefined();
  });
});
