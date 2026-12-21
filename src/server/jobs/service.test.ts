import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Cause, Effect, Layer, Queue, Stream } from "effect";

import {
  DownloadEngine,
  EngineError,
  type EngineProgress,
  type EngineRequest,
} from "../ports/DownloadEngine.ts";
import { hostGuardLayer, type Lookup } from "./hostGuard.ts";
import { jobCoreLayer } from "./service.ts";
import { cookie, eventually, memoryRepository, request, startJobs } from "./testKit.testing.ts";

const PUBLIC = "93.184.216.34";
const SECRET = "test-secret-test-secret-test-secret";

/** An engine whose downloads the test drives by hand. */
const fakeEngine = () => {
  const running = new Map<string, Queue.Queue<EngineProgress, EngineError | Cause.Done>>();
  const started: EngineRequest[] = [];
  const discarded: string[] = [];
  /** Bytes each job last reported, which a publish reports again. */
  const done = new Map<string, number>();
  /** Jobs whose transfer finished and was not discarded since. */
  const complete = new Set<string>();
  /** Lets a test hold a publish open, or make it or `discard` fail. */
  const control = {
    publishing: false,
    publishFails: false,
    completedFails: false,
    publishGate: Promise.resolve(),
    discardFails: false,
    onDiscard: (_jobId: string): void => {},
  };
  const layer = Layer.succeed(DownloadEngine, {
    download: (job) =>
      Stream.callback<EngineProgress, EngineError>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            started.push(job);
            running.set(job.jobId, queue);
          }),
          () => Effect.sync(() => void running.delete(job.jobId)),
        ),
      ),
    completed: (job) =>
      Effect.sync(() => {
        if (control.completedFails) throw new Error("Permission denied");
        return complete.has(job.jobId);
      }),
    publish: (job) =>
      Effect.gen(function* () {
        control.publishing = true;
        yield* Effect.promise(() => control.publishGate);
        if (control.publishFails) return yield* new EngineError({ reason: "Disk is read only" });
        const doneBytes = done.get(job.jobId) ?? 0;
        return { fileName: null, sizeBytes: null, doneBytes, speedBps: 0 };
      }),
    discard: (job) =>
      Effect.sync(() => {
        control.onDiscard(job.jobId);
        if (control.discardFails) throw new Error("Permission denied");
        discarded.push(job.jobId);
        complete.delete(job.jobId);
      }),
  });
  const queueOf = (id: string) => {
    const queue = running.get(id);
    if (!queue) throw new Error(`Not running: ${id}`);
    return queue;
  };
  return {
    layer,
    running,
    started,
    discarded,
    control,
    progress: (id: string, progress: EngineProgress) => {
      done.set(id, progress.doneBytes);
      return Queue.offerUnsafe(queueOf(id), progress);
    },
    complete: (id: string) => {
      complete.add(id);
      return Queue.endUnsafe(queueOf(id));
    },
    fail: (id: string, reason: string) =>
      Queue.failCauseUnsafe(queueOf(id), Cause.fail(new EngineError({ reason }))),
  };
};

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A job core over the fake engine; call `start` again to restart it. */
const setup = (options: { concurrency?: number; secret?: string } = {}) => {
  const downloadDir = mkdtempSync(join(tmpdir(), "hoard-core-"));
  cleanups.push(() => rmSync(downloadDir, { recursive: true, force: true }));
  const repository = memoryRepository();
  const engine = fakeEngine();
  const names: Record<string, string[]> = {
    "files.example": [PUBLIC],
    "internal.example": ["10.0.0.5"],
    "both.example": [PUBLIC, "127.0.0.1"],
    "allowed.lan": ["192.168.1.10"],
  };
  const lookup: Lookup = async (host) => {
    const addresses = names[host];
    if (!addresses) throw new Error("ENOTFOUND");
    return addresses;
  };

  const start = (secret = options.secret ?? SECRET) => {
    const jobs = startJobs(
      jobCoreLayer({
        downloadDir,
        secret,
        concurrency: options.concurrency ?? 3,
        resolveRetryMillis: 5,
        storageRetryMillis: 5,
      }).pipe(
        Layer.provide(engine.layer),
        Layer.provide(hostGuardLayer(["allowed.lan"], lookup)),
        Layer.provide(repository.layer),
      ),
    );
    cleanups.push(jobs.dispose);
    return jobs;
  };
  const create = (jobs: ReturnType<typeof start>, path: string, extra = {}) =>
    jobs.run((service) => service.create(request(`http://files.example/${path}`, extra)));

  return { repository, engine, names, start, create };
};

describe("creating a job", () => {
  test("returns no cookies, referer or user agent, and encrypts the cookies", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin", {
      tags: [" anime ", "anime", ""],
      referer: "http://files.example/page",
      userAgent: "Chrome",
      cookies: [cookie("files.example", "session", "s3cr3t-value")],
      fileName: "../../etc/pass wd",
    });

    expect(Object.keys(job).sort()).toEqual([
      "createdAt",
      "doneBytes",
      "error",
      "fileName",
      "id",
      "sizeBytes",
      "speedBps",
      "state",
      "tags",
      "url",
    ]);
    expect(job.tags).toEqual(["anime"]);
    expect(job.fileName).toBe("_.._etc_pass wd");

    const stored = repository.records.get(job.id);
    expect(stored?.cookies).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(stored?.cookies ?? []).toString("latin1")).not.toContain("s3cr3t-value");
    expect(Buffer.from(stored?.cookies ?? []).toString("latin1")).not.toContain("files.example");

    await eventually(() => engine.running.has(job.id));
    expect(engine.started[0]?.cookies).toEqual([
      cookie("files.example", "session", "s3cr3t-value"),
    ]);
    // Only the origin is kept: aria2 sends it to every redirect hop.
    expect(engine.started[0]?.referer).toBe("http://files.example/");
    expect(engine.started[0]?.userAgent).toBe("Chrome");
  });

  test.each([
    "ftp://files.example/a",
    "file:///etc/passwd",
    "not a url",
    "http://user:pass@files.example/a",
    "http://internal.example/a",
    "http://both.example/a",
    "http://127.0.0.1/a",
    "http://2130706433/a",
    "http://[::1]/a",
    "http://[::ffff:10.0.0.1]/a",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0/a",
    "http://unknown.example/a",
    "http://files.example/a\n  out=x",
  ])("refuses %p", async (url) => {
    const { repository, start } = setup();
    const jobs = start();
    const error = await jobs.run((service) => service.create(request(url)).pipe(Effect.flip));
    expect(error._tag).toBe("UrlRefused");
    expect(repository.records.size).toBe(0);
  });

  test("allows a private host that is allowlisted", async () => {
    const { start } = setup();
    const jobs = start();
    const job = await jobs.run((service) => service.create(request("http://allowed.lan/a")));
    expect(job.state).toBe("queued");
  });

  test("refuses control characters in cookies, referer and user agent", async () => {
    const { start } = setup();
    const jobs = start();
    for (const extra of [
      { referer: "x\ny" },
      { userAgent: "x\ry" },
      { cookies: [cookie("files.example", "a", "b\tc")] },
    ]) {
      const error = await jobs.run((service) =>
        service.create(request("http://files.example/a", extra)).pipe(Effect.flip),
      );
      expect(error._tag).toBe("UrlRefused");
    }
  });

  test("fails a queued job whose host became private before it started", async () => {
    const { repository, engine, names, start, create } = setup({ concurrency: 1 });
    const jobs = start();
    const first = await create(jobs, "first");
    await eventually(() => engine.running.has(first.id));
    const second = await create(jobs, "second", { cookies: [cookie("files.example", "a", "b")] });

    names["files.example"] = ["127.0.0.1"];
    engine.complete(first.id);
    const failed = await jobs.until(second.id, (job) => job.state === "failed");

    expect(failed.error).toContain("private");
    expect(engine.started.map((job) => job.jobId)).toEqual([first.id]);
    expect(engine.discarded).toEqual([first.id, second.id]);
    expect(repository.records.get(second.id)?.cookies).toBeNull();
  });

  test("retries a host that does not resolve at start, then fails the job", async () => {
    const { engine, names, start, create } = setup({ concurrency: 1 });
    const jobs = start();
    const first = await create(jobs, "first");
    await eventually(() => engine.running.has(first.id));
    const second = await create(jobs, "second");

    delete names["files.example"];
    engine.complete(first.id);
    const failed = await jobs.until(second.id, (job) => job.state === "failed");
    expect(failed.error).toBe("Could not resolve files.example");
  });
});

describe("running jobs", () => {
  test("runs at most `concurrency` jobs, oldest first", async () => {
    const { engine, start, create } = setup({ concurrency: 2 });
    const jobs = start();
    const ids: string[] = [];
    for (const name of ["a", "b", "c", "d"]) ids.push((await create(jobs, name)).id);

    await eventually(() => engine.running.size === 2);
    await Bun.sleep(50);
    expect([...engine.running.keys()].sort()).toEqual(ids.slice(0, 2).sort());

    engine.complete(ids[0] ?? "");
    await eventually(() => engine.running.has(ids[2] ?? ""));
    await Bun.sleep(50);
    expect(engine.running.size).toBe(2);

    engine.fail(ids[1] ?? "", "boom");
    await eventually(() => engine.running.has(ids[3] ?? ""));
    expect(engine.started.map((job) => job.jobId)).toEqual(ids);

    const listed = await jobs.run((service) => service.list);
    expect(listed.map((job) => job.id)).toEqual([...ids].reverse());
  });

  test("watch emits the current job, then changes, and ends when finished", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a", { cookies: [cookie("files.example", "a", "b")] });
    await eventually(() => engine.running.has(job.id));

    const events = jobs.run((service) => Stream.runCollect(service.watch(job.id)));
    await Bun.sleep(20);
    engine.progress(job.id, { fileName: "a.bin", sizeBytes: 10, doneBytes: 4, speedBps: 4 });
    await eventually(() => repository.records.get(job.id)?.doneBytes === 4);
    engine.progress(job.id, { fileName: "a (1).bin", sizeBytes: 10, doneBytes: 10, speedBps: 0 });
    engine.complete(job.id);

    const seen = await events;
    expect(seen.map((event) => [event.state, event.doneBytes])).toEqual([
      ["downloading", 0],
      ["downloading", 4],
      ["downloading", 10],
      ["done", 10],
    ]);
    expect(seen.at(-1)).toMatchObject({ fileName: "a (1).bin", speedBps: 0, error: null });
    expect(repository.records.get(job.id)?.cookies).toBeNull();
    // What the engine kept is dropped once the outcome is stored.
    await eventually(() => engine.discarded.includes(job.id));

    // A finished job is emitted once.
    expect((await jobs.run((service) => Stream.runCollect(service.watch(job.id)))).length).toBe(1);
  });

  test("a progress update that storage refuses does not fail the download", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));

    repository.faults.updates = 1;
    engine.progress(job.id, { fileName: null, sizeBytes: 10, doneBytes: 10, speedBps: 1 });
    await eventually(() => repository.faults.updates === 0);
    engine.complete(job.id);

    await jobs.until(job.id, (next) => next.state === "done");
    expect(repository.records.get(job.id)).toMatchObject({ state: "done", error: null });
  });

  test("a failed job loses its partial files and cookies", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a", { cookies: [cookie("files.example", "a", "b")] });
    await eventually(() => engine.running.has(job.id));
    engine.fail(job.id, "The server has no such file");

    const failed = await jobs.until(job.id, (next) => next.state === "failed");
    expect(failed.error).toBe("The server has no such file");
    expect(engine.discarded).toEqual([job.id]);
    expect(repository.records.get(job.id)?.cookies).toBeNull();
  });
});

describe("pause, resume, cancel", () => {
  test("pause stops the engine and keeps the files; the stream stays open", async () => {
    const { repository, engine, start, create } = setup({ concurrency: 1 });
    const jobs = start();
    const job = await create(jobs, "a", { cookies: [cookie("files.example", "a", "b")] });
    const next = await create(jobs, "b");
    await eventually(() => engine.running.has(job.id));

    let ended = false;
    const events = jobs.run((service) => Stream.runCollect(service.watch(job.id)));
    void events.then(() => (ended = true));

    const paused = await jobs.run((service) => service.pause(job.id));
    expect(paused.state).toBe("paused");
    expect(engine.running.has(job.id)).toBe(false);
    expect(engine.discarded).toEqual([]);
    expect(repository.records.get(job.id)?.cookies).not.toBeNull();
    // Its slot goes to the next job.
    await eventually(() => engine.running.has(next.id));
    await Bun.sleep(20);
    expect(ended).toBe(false);

    expect((await jobs.run((service) => service.resume(job.id))).state).toBe("queued");
    engine.complete(next.id);
    await eventually(() => engine.running.has(job.id));
    engine.complete(job.id);
    expect((await events).at(-1)?.state).toBe("done");
  });

  test("cancel deletes the files and cookies of running, paused and queued jobs", async () => {
    const { repository, engine, start, create } = setup({ concurrency: 2 });
    const jobs = start();
    const cookies = { cookies: [cookie("files.example", "a", "b")] };
    const running = await create(jobs, "a", cookies);
    const paused = await create(jobs, "b", cookies);
    const other = await create(jobs, "c", cookies);
    const queued = await create(jobs, "d", cookies);
    await eventually(() => engine.running.has(paused.id));
    await jobs.run((service) => service.pause(paused.id));

    await jobs.run((service) => service.cancel(queued.id));
    await jobs.run((service) => service.cancel(paused.id));
    await jobs.run((service) => service.cancel(running.id));

    await eventually(() => engine.running.has(other.id));
    expect(engine.running.has(running.id)).toBe(false);
    expect(engine.discarded).toEqual([queued.id, paused.id, running.id]);
    for (const id of [running.id, paused.id, queued.id]) {
      expect(repository.records.get(id)).toMatchObject({ state: "cancelled", cookies: null });
    }
  });

  test("refuses changes the state does not allow", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    const fails = (op: "pause" | "resume" | "cancel", id: string) =>
      jobs.run((service) =>
        service[op](id).pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        ),
      );

    expect(await fails("resume", job.id)).toBe("InvalidJobState");
    engine.complete(job.id);
    await jobs.until(job.id, (next) => next.state === "done");
    expect(await fails("pause", job.id)).toBe("InvalidJobState");
    expect(await fails("resume", job.id)).toBe("InvalidJobState");
    expect(await fails("cancel", job.id)).toBe("InvalidJobState");
    for (const op of ["pause", "resume", "cancel"] as const) {
      expect(await fails(op, "no-such-job")).toBe("JobNotFound");
    }
    expect(await jobs.run((service) => service.get("nope").pipe(Effect.flip))).toMatchObject({
      _tag: "JobNotFound",
    });
  });

  test("concurrent pause, resume and cancel leave one consistent job", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    await jobs.run((service) =>
      Effect.forEach(
        [
          service.pause(job.id),
          service.resume(job.id),
          service.pause(job.id),
          service.cancel(job.id),
        ],
        Effect.exit,
        { concurrency: "unbounded" },
      ),
    );
    await Bun.sleep(50);
    expect(repository.records.get(job.id)?.state).toBe("cancelled");
    expect(engine.running.size).toBe(0);
  });
});

describe("failures around the engine", () => {
  test("a pause that arrives while the file is published leaves the job done", async () => {
    const { repository, engine, start, create } = setup();
    let release = () => {};
    engine.control.publishGate = new Promise<void>((resolve) => (release = resolve));
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));
    engine.complete(job.id);
    await eventually(() => engine.control.publishing);

    const reads = repository.calls.find;
    const pause = jobs
      .run((service) => service.pause(job.id))
      .then(
        () => "accepted",
        (error: { readonly _tag: string }) => error._tag,
      );
    // It reads the job, then waits for the download to stop, without a pause.
    await eventually(() => repository.calls.find > reads);
    release();

    expect(await pause).toBe("InvalidJobState");
    expect((await jobs.run((service) => service.get(job.id))).state).toBe("done");
  });

  test("a published file is recorded even if the first write fails", async () => {
    const { repository, engine, start, create } = setup();
    let release = () => {};
    engine.control.publishGate = new Promise<void>((resolve) => (release = resolve));
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));
    engine.complete(job.id);
    await eventually(() => engine.control.publishing);

    repository.faults.updates = 1;
    release();

    await eventually(() => repository.records.get(job.id)?.state !== "downloading", 2000);
    expect(repository.records.get(job.id)).toMatchObject({ state: "done", error: null });
  });

  test("a refused publish keeps the bytes, and resuming publishes them", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin", { cookies: [cookie("files.example", "a", "b")] });
    await eventually(() => engine.running.has(job.id));
    engine.control.publishFails = true;
    engine.complete(job.id);

    const paused = await jobs.until(job.id, (next) => next.state === "paused");
    expect(paused.error).toBe("Could not save the file to the download folder");
    expect(engine.discarded).toEqual([]);
    expect(repository.records.get(job.id)?.cookies).not.toBeNull();

    engine.control.publishFails = false;
    await jobs.run((service) => service.resume(job.id));
    await jobs.until(job.id, (next) => next.state === "done");
    expect(engine.started.length).toBe(1);
    expect(repository.records.get(job.id)).toMatchObject({ error: null, cookies: null });
  });

  test("an outcome storage keeps refusing is written once it accepts", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));

    repository.faults.updates = 1_000_000;
    engine.complete(job.id);
    await Bun.sleep(50);
    // Nothing may cancel a job whose file is already published.
    await expect(jobs.run((service) => service.cancel(job.id))).rejects.toThrow();
    expect(engine.discarded).toEqual([]);

    repository.faults.updates = 0;
    await eventually(() => repository.records.get(job.id)?.state === "done");
  });

  test("a cancel is recorded as stopped before any file is deleted", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));
    let atDiscard: string | undefined;
    engine.control.onDiscard = (id) => (atDiscard = repository.records.get(id)?.state);

    await jobs.run((service) => service.cancel(job.id));

    // A restart from here would leave the job alone instead of downloading again.
    expect(atDiscard).toBe("paused");
  });

  test("a cancel that cannot delete the files leaves the job paused", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));

    engine.control.discardFails = true;
    await expect(jobs.run((service) => service.cancel(job.id))).rejects.toThrow();
    expect(await jobs.run((service) => service.get(job.id))).toMatchObject({
      state: "paused",
      speedBps: 0,
    });

    engine.control.discardFails = false;
    expect((await jobs.run((service) => service.cancel(job.id))).state).toBe("cancelled");
  });

  test("a scheduling pass that hits a storage error is tried again", async () => {
    const { repository, engine, start, create } = setup();
    const first = start();
    const job = await create(first, "a.bin");
    await eventually(() => engine.running.has(job.id));
    await first.dispose();

    // The restart reads the jobs once; the scheduler's first read then fails.
    Object.assign(repository.faults, { skip: 1, fail: 1 });
    start();
    await eventually(() => engine.running.has(job.id), 1000);
  });
});

describe("restart", () => {
  test("running and queued jobs continue, paused ones stay paused", async () => {
    const { repository, engine, start, create } = setup({ concurrency: 2 });
    const first = start();
    const cookies = { cookies: [cookie("files.example", "session", "kept")] };
    const running = await create(first, "a", cookies);
    const paused = await create(first, "b", cookies);
    await eventually(() => engine.running.size === 2);
    await first.run((service) => service.pause(paused.id));
    const other = await create(first, "c");
    const queued = await create(first, "d");
    await eventually(() => engine.running.has(other.id));
    await first.dispose();

    expect(engine.running.size).toBe(0);
    expect(engine.discarded).toEqual([]);
    expect(repository.records.get(running.id)?.state).toBe("downloading");
    expect(repository.records.get(queued.id)?.state).toBe("queued");
    engine.started.length = 0;

    const second = start();
    await eventually(() => engine.running.size === 2);
    // Both got the free slots; decrypting cookies decides which reaches the engine first.
    expect(engine.started.map((job) => job.jobId).sort()).toEqual([running.id, other.id].sort());
    expect(engine.started.find((job) => job.jobId === running.id)?.cookies).toEqual([
      cookie("files.example", "session", "kept"),
    ]);
    expect((await second.run((service) => service.get(paused.id))).state).toBe("paused");
    engine.complete(running.id);
    await eventually(() => engine.running.has(queued.id));
    expect(engine.running.has(paused.id)).toBe(false);
  });

  test("a job that was published but not recorded is done after a restart", async () => {
    const { repository, engine, start, create } = setup();
    const first = start();
    const job = await create(first, "a.bin");
    await eventually(() => engine.running.has(job.id));
    repository.faults.updates = 1_000_000;
    engine.complete(job.id);
    await Bun.sleep(50);
    await first.dispose();
    repository.faults.updates = 0;
    expect(repository.records.get(job.id)?.state).toBe("downloading");

    const second = start();
    expect((await second.run((service) => service.get(job.id))).state).toBe("done");
    expect(engine.started.length).toBe(1);
  });

  test("a job whose files cannot be read is paused, and the server still starts", async () => {
    const { repository, engine, start, create } = setup();
    const first = start();
    const job = await create(first, "a.bin");
    await eventually(() => engine.running.has(job.id));
    await first.dispose();

    engine.control.completedFails = true;
    const second = start();
    expect(await second.run((service) => service.get(job.id))).toMatchObject({
      state: "paused",
      error: "Could not save the file to the download folder",
    });
    expect(engine.discarded).toEqual([]);
    expect(repository.records.get(job.id)?.state).toBe("paused");
  });

  test("the server starts although storage refuses to requeue a job", async () => {
    const { repository, engine, start, create } = setup();
    const first = start();
    const job = await create(first, "a.bin");
    await eventually(() => engine.running.has(job.id));
    await first.dispose();

    repository.faults.updates = 1;
    const second = start();
    expect((await second.run((service) => service.get(job.id))).id).toBe(job.id);

    // The scheduler writes the held change, then starts the job again.
    await eventually(() => engine.started.length === 2);
    expect(repository.records.get(job.id)?.state).toBe("downloading");
  });

  test("what a finished job left behind is deleted after a restart", async () => {
    const { engine, start, create } = setup();
    const first = start();
    const job = await create(first, "a.bin");
    await eventually(() => engine.running.has(job.id));
    engine.control.discardFails = true;
    engine.fail(job.id, "boom");
    await first.until(job.id, (next) => next.state === "failed");
    await first.dispose();

    engine.control.discardFails = false;
    await start().run((service) => service.list);
    expect(engine.discarded).toEqual([job.id]);
  });

  test("a changed secret fails the job instead of using the cookies", async () => {
    const { repository, engine, start, create } = setup();
    const first = start();
    const job = await create(first, "a", { cookies: [cookie("files.example", "a", "b")] });
    await eventually(() => engine.running.has(job.id));
    await first.dispose();

    const second = start("another-secret-another-secret-12345");
    const failed = await second.until(job.id, (next) => next.state === "failed");
    expect(failed.error).toContain("cannot be decrypted");
    expect(repository.records.get(job.id)?.cookies).toBeNull();
    expect(engine.discarded).toEqual([job.id]);
  });

  test("cookies cannot be moved to another job", async () => {
    const { repository, engine, start, create } = setup({ concurrency: 1 });
    const jobs = start();
    const blocker = await create(jobs, "x");
    await eventually(() => engine.running.has(blocker.id));
    const a = await create(jobs, "a", { cookies: [cookie("files.example", "a", "1")] });
    const b = await create(jobs, "b", { cookies: [cookie("files.example", "b", "2")] });
    const stolen = repository.records.get(a.id)?.cookies ?? null;
    const target = repository.records.get(b.id);
    if (target) repository.records.set(b.id, { ...target, cookies: stolen });
    await jobs.run((service) => service.cancel(a.id));
    engine.complete(blocker.id);
    const failed = await jobs.until(b.id, (next) => next.state === "failed");
    expect(failed.error).toContain("cannot be decrypted");
  });
});
