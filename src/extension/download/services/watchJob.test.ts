import { describe, expect, test } from "bun:test";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { ApiError } from "../../../domain/ApiError.ts";
import type { Job, JobState } from "../../../domain/Job.ts";
import type { JobsApi } from "./JobsApi.ts";
import { watchJob } from "./watchJob.ts";

const job = (state: JobState, doneBytes = 0): Job => ({
  id: "j1",
  url: "https://a.example/f.zip",
  fileName: "f.zip",
  state,
  tags: [],
  sizeBytes: 100,
  doneBytes,
  speedBps: 10,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "laptop",
  createdByKeyId: 1,
});

const unused = Effect.die("unused");

/** A {@link JobsApi} whose live events and answers are scripted. */
const api = (
  events: Stream.Stream<Job, ApiError>,
  answers: ReadonlyArray<Job | ApiError> = [],
): JobsApi["Service"] => {
  let next = 0;
  return {
    list: unused,
    create: () => unused,
    control: () => unused,
    events: () => events,
    get: () =>
      Effect.suspend(() => {
        const answer = answers[next++];
        if (answer === undefined) return Effect.die("asked too often");
        return answer instanceof ApiError ? Effect.fail(answer) : Effect.succeed(answer);
      }),
  };
};

/** Collects a watch, moving the clock on `seconds` times. */
const collect = (service: JobsApi["Service"], seconds = 0) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Stream.runCollect(watchJob(service, "j1")));
      for (let i = 0; i < seconds; i++) yield* TestClock.adjust("1 second");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
  );

const lost = new ApiError({ status: 0, reason: "lost" });

describe("watchJob", () => {
  test("follows live events to the end without asking", async () => {
    const seen = await collect(api(Stream.make(job("downloading"), job("done", 100))));

    expect(seen.map(({ job, polling }) => [job.state, polling])).toEqual([
      ["downloading", null],
      ["done", null],
    ]);
  });

  test("polls when the live stream fails, and says why", async () => {
    const seen = await collect(
      api(Stream.fail(lost), [job("downloading", 50), job("done", 100)]),
      1,
    );

    expect(seen.map(({ job, polling }) => [job.state, polling])).toEqual([
      ["downloading", "lost"],
      ["done", "lost"],
    ]);
  });

  test("polls when the live stream ends before the job does", async () => {
    const seen = await collect(api(Stream.make(job("queued")), [job("cancelled")]));

    expect(seen.map(({ job, polling }) => [job.state, polling])).toEqual([
      ["queued", null],
      ["cancelled", "The live connection closed"],
    ]);
  });

  test("keeps trying while the server is away", async () => {
    const seen = await collect(
      api(Stream.fail(lost), [lost, new ApiError({ status: 502, reason: "gateway" }), job("done")]),
      3,
    );

    expect(seen.map(({ job }) => job.state)).toEqual(["done"]);
  });

  test("stops on an answer that will not change", async () => {
    const gone = new ApiError({ status: 404, reason: "No such job" });
    const failed = await collect(api(Stream.fail(gone), [gone])).catch((error: Error) => error);

    expect(failed).toMatchObject({ status: 404 });
  });
});
