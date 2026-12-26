import { describe, expect, test } from "bun:test";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { ApiError } from "../../../domain/ApiError.ts";
import type { Job, JobState } from "../../../domain/Job.ts";
import type { JobsApi } from "./JobsApi.ts";
import { type Watched, watchJob } from "./watchJob.ts";

const job = (state: JobState, doneBytes = 0): Job => ({
  id: "j1",
  url: "https://a.example/f.zip",
  engine: "aria2",
  media: null,
  fileName: "f.zip",
  state,
  category: "compressed",
  folder: "",
  sizeBytes: 100,
  doneBytes,
  speedBps: 10,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "laptop",
  createdByKeyId: 1,
  queuePosition: 1,
});

const unused = Effect.die("unused");

/** A {@link JobsApi} whose live events and answers are scripted. */
const api = (
  events: Stream.Stream<Job, ApiError>,
  answers: ReadonlyArray<Job | ApiError> = [],
): JobsApi["Service"] => {
  let next = 0;
  return {
    categories: Effect.die("unused"),
    pluginSites: Effect.die("unused"),
    create: () => unused,
    resolve: () => unused,
    control: () => unused,
    remove: () => unused,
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
const gone = new ApiError({ status: 404, reason: "No such job" });

/** A watched job's state and why it is polled, or `removed` and its last name. */
const followed = (watched: Watched): readonly [string, string | null] =>
  watched._tag === "Following"
    ? [watched.job.state, watched.polling]
    : ["removed", watched.job?.fileName ?? null];

/** State, bytes, why it is polled and whether it is removed, for either kind of value. */
const progress = (watched: Watched) =>
  watched._tag === "Following"
    ? [watched.job.state, watched.job.doneBytes, watched.polling, false]
    : [watched.job?.state ?? null, watched.job?.doneBytes ?? null, null, true];

describe("watchJob", () => {
  test("follows live events to the end without asking", async () => {
    const seen = await collect(api(Stream.make(job("downloading"), job("done", 100))));

    expect(seen.map(followed)).toEqual([
      ["downloading", null],
      ["done", null],
    ]);
  });

  test("polls when the live stream fails, and says why", async () => {
    const seen = await collect(
      api(Stream.fail(lost), [job("downloading", 50), job("done", 100)]),
      1,
    );

    expect(seen.map(followed)).toEqual([
      ["downloading", "lost"],
      ["done", "lost"],
    ]);
  });

  test("polls when the live stream ends before the job does", async () => {
    const seen = await collect(api(Stream.make(job("queued")), [job("failed")]));

    expect(seen.map(followed)).toEqual([
      ["queued", null],
      ["failed", "The live connection closed"],
    ]);
  });

  test("a job that is gone after it was seen was removed: the last value says so", async () => {
    // The server ends the live stream when the job is removed; polling then finds it gone.
    const seen = await collect(api(Stream.make(job("downloading", 40)), [gone]));

    expect(seen.map(progress)).toEqual([
      ["downloading", 40, null, false],
      ["downloading", 40, null, true],
    ]);
  });

  test("a removal found by polling ends on the job as last polled, not as last seen live", async () => {
    const seen = await collect(
      api(Stream.make(job("queued")), [job("downloading", 30), job("downloading", 70), gone]),
      2,
    );

    expect(seen.map(progress)).toEqual([
      ["queued", 0, null, false],
      ["downloading", 30, "The live connection closed", false],
      ["downloading", 70, "The live connection closed", false],
      ["downloading", 70, null, true],
    ]);
  });

  test("a job seen only by polling still counts as seen when it is removed", async () => {
    const seen = await collect(api(Stream.fail(lost), [job("paused", 20), gone]), 1);

    expect(seen.map(progress)).toEqual([
      ["paused", 20, "lost", false],
      ["paused", 20, null, true],
    ]);
  });

  test("keeps trying while the server is away", async () => {
    const seen = await collect(
      api(Stream.fail(lost), [lost, new ApiError({ status: 502, reason: "gateway" }), job("done")]),
      3,
    );

    expect(seen.map((watched) => followed(watched)[0])).toEqual(["done"]);
  });

  test("says a job that is not on the server was removed", async () => {
    const seen = await collect(api(Stream.fail(gone), [gone]));

    expect(seen.map(followed)).toEqual([["removed", null]]);
  });

  test("says so when the job is removed while it is followed, with its last name", async () => {
    // The server ends the live stream of a removed job, and the poll finds it gone.
    const seen = await collect(api(Stream.make(job("downloading", 50)), [gone]));

    expect(seen.map(followed)).toEqual([
      ["downloading", null],
      ["removed", "f.zip"],
    ]);
  });

  test("stops on any other answer that will not change", async () => {
    const refused = new ApiError({ status: 401, reason: "Missing, unknown or revoked API key" });
    const failed = await collect(api(Stream.fail(refused), [refused])).catch(
      (error: Error) => error,
    );

    expect(failed).toMatchObject({ status: 401 });
  });
});
