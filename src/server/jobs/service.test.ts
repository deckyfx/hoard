import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer, Stream } from "effect";

import { DEFAULT_MEDIA, type JobState } from "../../domain/Job.ts";
import type { Resolved } from "../../domain/Resolve.ts";
import { logText } from "../testing.ts";

import { hostGuardLayer, type Lookup } from "./hostGuard.ts";
import { queueOf } from "../../domain/queue.ts";
import { jobCoreLayer } from "./service.ts";
import {
  cookie,
  CREATOR,
  eventually,
  fakeEngine,
  fakeLookup,
  memoryCategories,
  memoryRepository,
  TEST_PAGE,
  memorySettings,
  request,
  startJobs,
} from "./testKit.testing.ts";

const PUBLIC = "93.184.216.34";
const SECRET = "test-secret-test-secret-test-secret";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Everything logged to the console until the test ends, as text. */
const captureLogs = () => {
  const calls: unknown[][] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    const spy = spyOn(console, method).mockImplementation((...args) => void calls.push(args));
    cleanups.push(() => spy.mockRestore());
  }
  return () => logText(calls);
};

/** A job core over the fake engine; call `start` again to restart it. */
const setup = (
  options: {
    concurrency?: number;
    /** Finished files go to their category's folder. */
    sort?: boolean;
    secret?: string;
    lookup?: Parameters<typeof fakeLookup>[0];
  } = {},
) => {
  const downloadDir = mkdtempSync(join(tmpdir(), "hoard-core-"));
  cleanups.push(() => rmSync(downloadDir, { recursive: true, force: true }));
  const repository = memoryRepository();
  const engine = fakeEngine();
  const settings = memorySettings({
    simultaneousDownloads: options.concurrency ?? 3,
    sortIntoFolders: options.sort ?? false,
  });
  const categories = memoryCategories();
  const pages = fakeLookup(options.lookup);
  const names: Record<string, string[]> = {
    "files.example": [PUBLIC],
    "player.example": [PUBLIC],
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
        resolveRetryMillis: 5,
        storageRetryMillis: 5,
      }).pipe(
        Layer.provide(engine.layer),
        Layer.provide(pages.layer),
        Layer.provide(hostGuardLayer(["allowed.lan"], lookup)),
        Layer.provide(repository.layer),
        Layer.provide(settings.layer),
        Layer.provide(categories.layer),
      ),
    );
    cleanups.push(jobs.dispose);
    return jobs;
  };
  const create = (jobs: ReturnType<typeof start>, path: string, extra = {}) =>
    jobs.run((service) => service.create(request(`http://files.example/${path}`, extra), CREATOR));

  return { downloadDir, repository, engine, settings, categories, pages, names, start, create };
};

describe("creating a job", () => {
  test("returns no cookies, referer or user agent, and encrypts the cookies", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin", {
      referer: "http://files.example/page",
      userAgent: "Chrome",
      cookies: [cookie("files.example", "session", "s3cr3t-value")],
      fileName: "../../etc/pass wd",
    });

    expect(Object.keys(job).sort()).toEqual([
      "category",
      "createdAt",
      "createdBy",
      "createdByKeyId",
      "doneBytes",
      "engine",
      "error",
      "fileName",
      "folder",
      "id",
      "media",
      "queuePosition",
      "sizeBytes",
      "speedBps",
      "state",
      "url",
    ]);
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
    const error = await jobs.run((service) =>
      service.create(request(url), CREATOR).pipe(Effect.flip),
    );
    expect(error._tag).toBe("UrlRefused");
    expect(repository.records.size).toBe(0);
  });

  test("allows a private host that is allowlisted", async () => {
    const { start } = setup();
    const jobs = start();
    const job = await jobs.run((service) =>
      service.create(request("http://allowed.lan/a"), CREATOR),
    );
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
        service.create(request("http://files.example/a", extra), CREATOR).pipe(Effect.flip),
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

describe("yt-dlp jobs", () => {
  test("start by being looked up, and follow the engine's phase to done", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "watch?v=abc", { engine: "ytdlp" });
    expect(job).toMatchObject({ engine: "ytdlp", media: { kind: "video", maxHeight: null } });
    await eventually(() => engine.running.has(job.id));
    expect(repository.records.get(job.id)?.state).toBe("resolving");
    expect(engine.started[0]).toMatchObject({ engine: "ytdlp", media: DEFAULT_MEDIA });

    const phases = [
      { phase: "downloading", doneBytes: 10 },
      { phase: "post-processing", doneBytes: 100 },
    ] as const;
    for (const { phase, doneBytes } of phases) {
      engine.progress(job.id, {
        phase,
        fileName: "Clip.mp4",
        sizeBytes: 100,
        doneBytes,
        speedBps: 0,
      });
      await eventually(() => repository.records.get(job.id)?.state === phase);
    }
    engine.complete(job.id);
    await jobs.until(job.id, (next) => next.state === "done");
  });

  test("keep their choices, and an aria2 job has none", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const audio = { kind: "audio", maxHeight: null } as const;
    const song = await create(jobs, "watch?v=song", { engine: "ytdlp", media: audio });
    const file = await create(jobs, "file.iso");
    await eventually(() => engine.started.length === 2);
    expect(song.media).toEqual(audio);
    expect(file).toMatchObject({ engine: "aria2", media: null });
    expect(engine.started.find((one) => one.jobId === file.id)).toMatchObject({
      engine: "aria2",
      media: null,
    });
  });

  test("restarted by Apply go back to being looked up, in the same slot", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "watch?v=abc", { engine: "ytdlp" });
    await eventually(() => engine.running.has(job.id));
    engine.progress(job.id, {
      phase: "post-processing",
      fileName: null,
      sizeBytes: 5,
      doneBytes: 5,
      speedBps: 0,
    });
    await eventually(() => repository.records.get(job.id)?.state === "post-processing");
    const seen: Array<string> = [];
    const watching = jobs.run((service) =>
      service.watch(job.id).pipe(
        Stream.tap((next) => Effect.sync(() => seen.push(next.state))),
        Stream.takeUntil((next) => next.state === "resolving"),
        Stream.runDrain,
      ),
    );

    expect(await jobs.run((service) => service.restartRunning("all"))).toBe(1);
    await watching;
    expect(seen.at(-1)).toBe("resolving");
    await eventually(() => engine.started.filter((one) => one.jobId === job.id).length === 2);
  });

  test("whose processing failed are paused with their files and cookies, and resume", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "watch?v=abc", {
      engine: "ytdlp",
      cookies: [cookie("files.example", "sid", "s3cr3t")],
    });
    await eventually(() => engine.running.has(job.id));
    engine.failKeeping(job.id, "Postprocessing: Conversion failed!");
    const paused = await jobs.until(job.id, (next) => next.state === "paused");
    expect(paused.error).toBe("Postprocessing: Conversion failed!");
    expect(engine.discarded).toEqual([]);
    expect(repository.records.get(job.id)?.cookies).not.toBeNull();

    await jobs.run((service) => service.resume(job.id));
    await eventually(() => engine.started.filter((one) => one.jobId === job.id).length === 2);
    expect(engine.started.at(-1)?.cookies).toEqual([cookie("files.example", "sid", "s3cr3t")]);
  });

  test("still running after a restart are queued again and continue", async () => {
    const { repository, engine, start, create } = setup();
    const first = start();
    const job = await create(first, "watch?v=abc", { engine: "ytdlp" });
    await eventually(() => engine.running.has(job.id));
    engine.progress(job.id, {
      phase: "post-processing",
      fileName: null,
      sizeBytes: 5,
      doneBytes: 5,
      speedBps: 0,
    });
    await eventually(() => repository.records.get(job.id)?.state === "post-processing");
    await first.dispose();
    engine.started.length = 0;

    start();
    await eventually(() => engine.running.has(job.id));
    expect(repository.records.get(job.id)?.state).toBe("resolving");
  });
});

describe("auto jobs", () => {
  test("a page is looked up as the job starts, and goes to yt-dlp with the default choice", async () => {
    const { repository, engine, pages, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "watch?v=abc", {
      engine: "auto",
      referer: "http://files.example/list?token=1",
      userAgent: "Chrome",
      cookies: [cookie("files.example", "sid", "s3cr3t")],
    });
    expect(job).toMatchObject({ engine: "auto", media: null, state: "queued" });
    await eventually(() => engine.running.has(job.id));
    expect(pages.asked).toEqual([
      {
        url: "http://files.example/watch?v=abc",
        referer: "http://files.example/",
        userAgent: "Chrome",
        cookies: [cookie("files.example", "sid", "s3cr3t")],
      },
    ]);
    expect(engine.started[0]).toMatchObject({ engine: "ytdlp", media: DEFAULT_MEDIA });
    expect(repository.records.get(job.id)).toMatchObject({
      engine: "ytdlp",
      media: DEFAULT_MEDIA,
      state: "resolving",
    });
    expect(await jobs.run((service) => service.get(job.id))).toMatchObject({ engine: "ytdlp" });
  });

  test("a file, and an address yt-dlp does not know, go to aria2", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const file = await create(jobs, "file.iso", { engine: "auto" });
    const unknown = await create(jobs, "unknown/page", { engine: "auto" });
    await eventually(() => engine.running.has(file.id) && engine.running.has(unknown.id));
    for (const id of [file.id, unknown.id]) {
      expect(repository.records.get(id)).toMatchObject({
        engine: "aria2",
        media: null,
        state: "downloading",
      });
    }
    expect(engine.started.map((one) => one.engine)).toEqual(["aria2", "aria2"]);
  });

  test("an address a plugin is for is looked up, though it was sent as a file", async () => {
    const { pages, start } = setup();
    const jobs = start();
    for (const engine of [{}, { engine: "aria2" }] as const) {
      const job = await jobs.run((service) =>
        service.create(request("http://player.example/e/1", engine), CREATOR),
      );
      expect(job).toMatchObject({ engine: "auto" });
    }
    await eventually(() => pages.asked.length === 2);
  });

  test("a failed lookup fails the job with its reason", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "broken", { engine: "auto" });
    const failed = await jobs.until(job.id, (next) => next.state === "failed");
    expect(failed).toMatchObject({ engine: "auto", error: "HTTP Error 403: Forbidden" });
    expect(engine.started).toEqual([]);
  });

  test("take no choices: those are for yt-dlp jobs", async () => {
    const { start } = setup();
    const jobs = start();
    const refused = await jobs.run((service) =>
      service
        .create(
          request("http://files.example/watch?v=abc", {
            engine: "auto",
            media: { kind: "audio", maxHeight: null },
          }),
          CREATOR,
        )
        .pipe(Effect.flip),
    );
    expect(refused).toMatchObject({
      _tag: "UrlRefused",
      reason: "Video and sound choices are only for streaming sites",
    });
  });

  test("can be paused while being looked up, and are looked up again on resume", async () => {
    let answer: Effect.Effect<Resolved> = Effect.never;
    const { engine, pages, start, create } = setup({ lookup: () => answer });
    const jobs = start();
    const job = await create(jobs, "watch?v=abc", { engine: "auto" });
    await eventually(() => pages.asked.length === 1);
    expect((await jobs.run((service) => service.pause(job.id))).state).toBe("paused");
    expect(engine.discarded).toEqual([]);

    answer = Effect.succeed(TEST_PAGE);
    await jobs.run((service) => service.resume(job.id));
    await eventually(() => engine.running.has(job.id));
    expect(pages.asked).toHaveLength(2);
  });

  test("keep the engine they got: a restart does not look them up again", async () => {
    const { repository, engine, pages, start, create } = setup();
    const first = start();
    const job = await create(first, "watch?v=abc", { engine: "auto" });
    await eventually(() => engine.running.has(job.id));
    await first.dispose();
    engine.started.length = 0;

    start();
    await eventually(() => engine.running.has(job.id));
    expect(pages.asked).toHaveLength(1);
    expect(engine.started[0]).toMatchObject({ engine: "ytdlp" });
    expect(repository.records.get(job.id)?.engine).toBe("ytdlp");
  });

  test("removed before they start leave no files to discard", async () => {
    const { engine, start, create } = setup({ lookup: () => Effect.never });
    const jobs = start();
    const job = await create(jobs, "watch?v=abc", { engine: "auto" });
    await jobs.run((service) => service.remove(job.id, { deleteFile: false }));
    expect(engine.discarded).toEqual([]);
  });
});

describe("pause and resume", () => {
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

  test("refuses changes the state does not allow", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    const fails = (op: "pause" | "resume", id: string) =>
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
    for (const op of ["pause", "resume"] as const) {
      expect(await fails(op, "no-such-job")).toBe("JobNotFound");
    }
    expect(await jobs.run((service) => service.get("nope").pipe(Effect.flip))).toMatchObject({
      _tag: "JobNotFound",
    });
  });

  test("concurrent pause, resume and remove leave no job and nothing running", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    await jobs.run((service) =>
      Effect.all(
        [
          Effect.exit(service.pause(job.id)),
          Effect.exit(service.resume(job.id)),
          Effect.exit(service.pause(job.id)),
          Effect.exit(service.remove(job.id, { deleteFile: false })),
        ],
        { concurrency: "unbounded" },
      ),
    );
    await Bun.sleep(50);
    expect(repository.records.has(job.id)).toBe(false);
    expect(engine.running.size).toBe(0);
  });
});

describe("removing a job", () => {
  const STATES: ReadonlyArray<JobState> = [
    "queued",
    "resolving",
    "downloading",
    "post-processing",
    "paused",
    "done",
    "failed",
  ];

  /**
   * A job named `x.bin` in `state`, with cookies, and a file `x.bin` in the download
   * folder: the job's own published file when done, else another file that happens to
   * have its name, which removing an unfinished job must not touch.
   */
  const prepare = async (state: JobState) => {
    const test = setup({ concurrency: 1 });
    const jobs = test.start();
    const blocker = state === "queued" ? await test.create(jobs, "blocker") : null;
    if (blocker) await eventually(() => test.engine.running.has(blocker.id));
    const job = await test.create(jobs, "x", {
      fileName: "x.bin",
      cookies: [cookie("files.example", "a", "b")],
    });
    const id = job.id;
    if (state !== "queued") await eventually(() => test.engine.running.has(id));
    if (state === "resolving" || state === "post-processing") {
      // States only a resolving engine sets, while the download runs.
      await jobs.run(() => Effect.void);
      const record = test.repository.records.get(id);
      if (record) test.repository.records.set(id, { ...record, state });
    }
    if (state === "paused") await jobs.run((service) => service.pause(id));
    if (state === "done" || state === "failed") {
      if (state === "done") test.engine.complete(id);
      else test.engine.fail(id, "The host went away");
      await jobs.until(id, (next) => next.state === state);
    }
    expect(test.repository.records.get(id)?.state).toBe(state);
    writeFileSync(join(test.downloadDir, "x.bin"), "bytes");
    return { ...test, jobs, id, blocker };
  };

  test.each(
    STATES.flatMap((state) => [false, true].map((deleteFile) => [state, deleteFile] as const)),
  )(
    "removes a %s job (deleteFile %p) with its files, and only a finished file when asked",
    async (state, deleteFile) => {
      const { jobs, id, repository, engine, downloadDir } = await prepare(state);
      const removed = await jobs.run((service) => service.remove(id, { deleteFile }));

      const file = state !== "done" ? "partial-deleted" : deleteFile ? "deleted" : "kept";
      expect(removed).toEqual({ removed: true, file });
      expect(repository.records.has(id)).toBe(false);
      expect(engine.running.has(id)).toBe(false);
      expect(engine.discarded).toContain(id);
      expect(existsSync(join(downloadDir, "x.bin"))).toBe(file !== "deleted");
      const gone = await jobs.run((service) =>
        Effect.all([Effect.flip(service.get(id)), Effect.flip(service.remove(id, { deleteFile }))]),
      );
      expect(gone.map((error) => error._tag)).toEqual(["JobNotFound", "JobNotFound"]);
    },
  );

  test("a running job gives its slot to the next one, and its watch ends", async () => {
    const { engine, start, create } = setup({ concurrency: 1 });
    const jobs = start();
    const job = await create(jobs, "a");
    const next = await create(jobs, "b");
    await eventually(() => engine.running.has(job.id));
    const events = jobs.run((service) => Stream.runCollect(service.watch(job.id)));
    await Bun.sleep(20);

    await jobs.run((service) => service.remove(job.id, { deleteFile: false }));
    // Recorded as stopped before its files went, then the watch ended.
    expect((await events).map((event) => event.state)).toEqual(["downloading", "paused"]);
    await eventually(() => engine.running.has(next.id));
  });

  test("a finished file that is gone already is missing, and the job is removed", async () => {
    const { jobs, id, repository, downloadDir } = await prepare("done");
    rmSync(join(downloadDir, "x.bin"));
    expect(await jobs.run((service) => service.remove(id, { deleteFile: true }))).toEqual({
      removed: true,
      file: "missing",
    });
    expect(repository.records.has(id)).toBe(false);
  });

  test("a finished job storage refuses to delete keeps its file, so it never names a free one", async () => {
    const { jobs, id, repository, downloadDir } = await prepare("done");
    repository.faults.removes = 1;
    await expect(jobs.run((service) => service.remove(id, { deleteFile: true }))).rejects.toThrow();
    // The job is still there, and so is its file: no later download can take the name.
    expect(repository.records.get(id)?.state).toBe("done");
    expect(existsSync(join(downloadDir, "x.bin"))).toBe(true);

    expect(await jobs.run((service) => service.remove(id, { deleteFile: true }))).toEqual({
      removed: true,
      file: "deleted",
    });
    expect(existsSync(join(downloadDir, "x.bin"))).toBe(false);
  });

  test("a finished file Hoard may not delete leaves the job as it was", async () => {
    const { jobs, id, repository, downloadDir } = await prepare("done");
    const outside = mkdtempSync(join(tmpdir(), "hoard-outside-"));
    cleanups.push(() => rmSync(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, "secret.txt"), "secret");
    rmSync(join(downloadDir, "x.bin"));
    symlinkSync(join(outside, "secret.txt"), join(downloadDir, "x.bin"));

    const error = await jobs.run((service) =>
      service.remove(id, { deleteFile: true }).pipe(Effect.flip),
    );
    expect(error._tag).toBe("FileRefused");
    expect(repository.records.get(id)?.state).toBe("done");
    expect(existsSync(join(outside, "secret.txt"))).toBe(true);
    expect(lstatSync(join(downloadDir, "x.bin")).isSymbolicLink()).toBe(true);

    // Without deleting the file it goes, and the link stays.
    expect(await jobs.run((service) => service.remove(id, { deleteFile: false }))).toEqual({
      removed: true,
      file: "kept",
    });
  });

  test.each([false, true])(
    "a remove while the file is published waits, then treats the job as finished (deleteFile %p)",
    async (deleteFile) => {
      const { repository, engine, start, create, downloadDir } = setup();
      let release = () => {};
      engine.control.publishGate = new Promise<void>((resolve) => (release = resolve));
      const jobs = start();
      const job = await create(jobs, "x", { fileName: "x.bin" });
      await eventually(() => engine.running.has(job.id));
      engine.complete(job.id);
      await eventually(() => engine.control.publishing);
      // What the publish puts in place.
      writeFileSync(join(downloadDir, "x.bin"), "bytes");

      const reads = repository.calls.find;
      const removal = jobs.run((service) => service.remove(job.id, { deleteFile }));
      // It has read the job and waits for the publish, which nothing interrupts.
      await eventually(() => repository.calls.find > reads);
      await Bun.sleep(20);
      expect(repository.records.has(job.id)).toBe(true);
      release();

      expect(await removal).toEqual({ removed: true, file: deleteFile ? "deleted" : "kept" });
      expect(repository.records.has(job.id)).toBe(false);
      expect(existsSync(join(downloadDir, "x.bin"))).toBe(!deleteFile);
      expect(engine.running.size).toBe(0);
    },
  );

  test("a remove racing the scheduler leaves nothing running", async () => {
    const { repository, engine, start, create } = setup({ concurrency: 1 });
    const jobs = start();
    const first = await create(jobs, "a");
    const second = await create(jobs, "b");
    await eventually(() => engine.running.has(first.id));

    // The slot frees and the second job is about to start, while it is removed.
    engine.complete(first.id);
    await jobs.run((service) => service.remove(second.id, { deleteFile: true }));
    await Bun.sleep(50);
    expect(engine.running.has(second.id)).toBe(false);
    expect(repository.records.has(second.id)).toBe(false);
    expect(engine.discarded).toContain(second.id);
  });

  test("a remove that cannot delete the files leaves the job paused, to be removed again", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));

    engine.control.discardFails = true;
    await expect(
      jobs.run((service) => service.remove(job.id, { deleteFile: false })),
    ).rejects.toThrow();
    expect(repository.records.get(job.id)).toMatchObject({ state: "paused", speedBps: 0 });
    expect(engine.running.has(job.id)).toBe(false);

    engine.control.discardFails = false;
    expect(await jobs.run((service) => service.remove(job.id, { deleteFile: false }))).toEqual({
      removed: true,
      file: "partial-deleted",
    });
  });

  test("a record storage refuses to delete stays paused, and a second remove finishes", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));

    repository.faults.removes = 1;
    await expect(
      jobs.run((service) => service.remove(job.id, { deleteFile: false })),
    ).rejects.toThrow();
    expect(repository.records.get(job.id)?.state).toBe("paused");
    await jobs.run((service) => service.remove(job.id, { deleteFile: false }));
    expect(repository.records.has(job.id)).toBe(false);
  });
});

describe("speed limit", () => {
  test("each download takes the limit set when it starts or resumes", async () => {
    const { engine, settings, start, create } = setup();
    const jobs = start();
    settings.control.current = { ...settings.control.current, downloadSpeedLimit: 4096 };
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    expect(engine.started.at(-1)?.speedLimit).toBe(4096);

    await jobs.run((service) => service.pause(job.id));
    settings.control.current = { ...settings.control.current, downloadSpeedLimit: 8192 };
    await jobs.run((service) => service.resume(job.id));
    await eventually(() => engine.started.length === 2);
    expect(engine.started.at(-1)?.speedLimit).toBe(8192);

    settings.control.current = { ...settings.control.current, downloadSpeedLimit: null };
    const other = await create(jobs, "b");
    await eventually(() => engine.running.has(other.id));
    expect(engine.started.at(-1)?.speedLimit).toBeNull();
  });

  test("a limit that cannot be read keeps the last one read, and the download runs", async () => {
    const { engine, settings, start, create } = setup();
    const jobs = start();
    settings.control.current = { ...settings.control.current, downloadSpeedLimit: 4096 };
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));

    // The store throws, as the SQLite one does on a read or decode error: a defect.
    const logs = captureLogs();
    settings.control.fails = true;
    await jobs.run((service) => service.pause(job.id));
    await jobs.run((service) => service.resume(job.id));
    await eventually(() => engine.started.length === 2);
    expect(engine.started.at(-1)?.speedLimit).toBe(4096);
    expect((await jobs.run((service) => service.get(job.id))).state).toBe("downloading");
    // Logged by kind only: the error's message is not.
    expect(logs()).toContain("The settings could not be read (Error)");
    expect(logs()).not.toContain("Storage is unavailable");
  });

  test("a limit that cannot be read before any read worked keeps the one read at startup", async () => {
    const { engine, settings, start, create } = setup();
    settings.control.current = { ...settings.control.current, downloadSpeedLimit: 4096 };
    const jobs = start();
    await jobs.run((service) => service.list);
    // The first read after startup fails: the download still starts limited.
    settings.control.fails = true;
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    expect(engine.started.at(-1)?.speedLimit).toBe(4096);
  });

  test("restarting running downloads restarts only those, in their own slots", async () => {
    const { repository, engine, settings, start, create } = setup({ concurrency: 2 });
    const jobs = start();
    const a = await create(jobs, "a");
    const b = await create(jobs, "b");
    const c = await create(jobs, "c");
    await eventually(() => engine.running.has(a.id) && engine.running.has(b.id));
    // b waits again, older than the running c: a restart that queued c would lose its slot to b.
    await jobs.run((service) => service.pause(b.id));
    await eventually(() => engine.running.has(c.id));
    await jobs.run((service) => service.resume(b.id));
    const paused = await create(jobs, "d");
    await jobs.run((service) => service.pause(paused.id));
    expect(engine.started.map((job) => job.jobId)).toEqual([a.id, b.id, c.id]);

    settings.control.current = { ...settings.control.current, downloadSpeedLimit: 2048 };
    expect(await jobs.run((service) => service.restartRunning("all"))).toBe(2);
    await eventually(() => engine.running.has(a.id) && engine.running.has(c.id));
    const again = engine.started.slice(3);
    expect(again.map((job) => job.jobId).sort()).toEqual([a.id, c.id].sort());
    expect(again.map((job) => job.speedLimit)).toEqual([2048, 2048]);
    // Their partial files are kept: a restart is a pause and a resume.
    expect(engine.discarded).toEqual([]);
    await Bun.sleep(30);
    expect(repository.records.get(b.id)?.state).toBe("queued");
    expect(repository.records.get(paused.id)?.state).toBe("paused");
    expect([...engine.running.keys()].sort()).toEqual([a.id, c.id].sort());
  });

  test("a restart for yt-dlp leaves a plain file's download alone", async () => {
    const { engine, start, create } = setup({ concurrency: 2 });
    const jobs = start();
    const file = await create(jobs, "a");
    const video = await create(jobs, "watch?v=abc", { engine: "ytdlp" });
    await eventually(() => engine.running.has(file.id) && engine.running.has(video.id));
    expect(await jobs.run((service) => service.restartRunning("ytdlp"))).toBe(1);
    await eventually(() => engine.started.length === 3);
    expect(engine.started.map((job) => job.jobId)).toEqual([file.id, video.id, video.id]);
  });

  test("a restart for yt-dlp leaves a job that is only being looked up alone", async () => {
    const { pages, repository, start, create } = setup({ lookup: () => Effect.never });
    const jobs = start();
    const job = await create(jobs, "page", { engine: "auto" });
    await eventually(() => pages.asked.length === 1);
    expect(await jobs.run((service) => service.restartRunning("ytdlp"))).toBe(0);
    await Bun.sleep(30);
    expect(pages.asked).toHaveLength(1);
    expect(repository.records.get(job.id)?.state).toBe("resolving");
  });

  test("a restart that fails after the stop queues the job again, and it runs", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    const events = jobs.run((service) =>
      Stream.runCollect(service.watch(job.id).pipe(Stream.take(3))),
    );
    await Bun.sleep(20);

    const logs = captureLogs();
    // Reading the job again, after the stop, dies.
    repository.faults.finds = 1;
    expect(await jobs.run((service) => service.restartRunning("all"))).toBe(0);
    expect((await events).map((event) => event.state)).toEqual([
      "downloading",
      "queued",
      "downloading",
    ]);
    await eventually(() => engine.running.has(job.id));
    expect(engine.started.length).toBe(2);
    expect(engine.discarded).toEqual([]);
    expect(logs()).toContain("could not be restarted (Error)");
    expect(logs()).not.toContain("Storage is unavailable");
  });

  test("a download that finishes while it is restarted is not started again", async () => {
    const { engine, start, create } = setup();
    let release = () => {};
    engine.control.publishGate = new Promise<void>((resolve) => (release = resolve));
    const jobs = start();
    const job = await create(jobs, "a");
    await eventually(() => engine.running.has(job.id));
    engine.complete(job.id);
    await eventually(() => engine.control.publishing);

    const restarted = jobs.run((service) => service.restartRunning("all"));
    await Bun.sleep(20);
    release();
    expect(await restarted).toBe(0);
    expect((await jobs.run((service) => service.get(job.id))).state).toBe("done");
    expect(engine.started.length).toBe(1);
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
    // Nothing may remove a job whose file is published but not recorded yet.
    await expect(
      jobs.run((service) => service.remove(job.id, { deleteFile: false })),
    ).rejects.toThrow();
    expect(engine.discarded).toEqual([]);

    repository.faults.updates = 0;
    await eventually(() => repository.records.get(job.id)?.state === "done");
  });

  test("a remove is recorded as stopped before any file is deleted", async () => {
    const { repository, engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(job.id));
    let atDiscard: string | undefined;
    engine.control.onDiscard = (id) => (atDiscard = repository.records.get(id)?.state);

    await jobs.run((service) => service.remove(job.id, { deleteFile: false }));

    // A restart from here would leave the job alone instead of downloading again.
    expect(atDiscard).toBe("paused");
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

describe("the queue", () => {
  /** One running job, and `names` waiting after it, each named by its file. */
  const waiting = async (...names: ReadonlyArray<string>) => {
    const world = setup({ concurrency: 1 });
    const jobs = world.start();
    const ids: Record<string, string> = {};
    for (const name of ["run", ...names]) ids[name] = (await world.create(jobs, name)).id;
    await eventually(() => world.engine.running.has(ids["run"]!));
    const nameOf = (id: string) => Object.keys(ids).find((name) => ids[name] === id) ?? id;
    /** The waiting jobs' names, in the order they start. */
    const order = async () =>
      queueOf(await jobs.run((service) => service.list)).map((job) => nameOf(job.id));
    const move = (name: string, before: string | null) =>
      jobs.run((service) => service.move(ids[name]!, before === null ? null : ids[before]!));
    return { ...world, jobs, ids, order, move, nameOf };
  };

  test("a waiting job moves before another one or to the end, and starts in that order", async () => {
    const { engine, ids, order, move, nameOf } = await waiting("a", "b", "c", "d");
    expect(await order()).toEqual(["a", "b", "c", "d"]);
    await move("d", "a");
    expect(await order()).toEqual(["d", "a", "b", "c"]);
    await move("d", "c");
    expect(await order()).toEqual(["a", "b", "d", "c"]);
    await move("a", null);
    expect(await order()).toEqual(["b", "d", "c", "a"]);
    await move("d", "d");
    expect(await order()).toEqual(["b", "d", "c", "a"]);

    for (const name of ["run", "b", "d", "c"]) {
      await eventually(() => engine.running.has(ids[name]!));
      engine.complete(ids[name]!);
    }
    await eventually(() => engine.running.has(ids["a"]!));
    expect(engine.started.map((job) => nameOf(job.jobId))).toEqual(["run", "b", "d", "c", "a"]);
  });

  test("everybody watching a job whose place changed is told", async () => {
    const { jobs, ids, move } = await waiting("a", "b", "c");
    const seen: number[] = [];
    const watching = jobs.run((service) =>
      service.watch(ids["a"]!).pipe(
        Stream.tap((job) => Effect.sync(() => seen.push(job.queuePosition))),
        Stream.take(2),
        Stream.runDrain,
      ),
    );
    await eventually(() => seen.length === 1);
    await move("c", "a");
    await watching;
    const [before, after] = seen;
    expect(after).toBeGreaterThan(before!);
    expect(after).toBe((await jobs.run((service) => service.get(ids["a"]!))).queuePosition);
  });

  test("storage that fails right after the move neither fails it nor keeps it from the watchers", async () => {
    const { jobs, ids, move, repository } = await waiting("a", "b");
    const seen: number[] = [];
    const watching = jobs.run((service) =>
      service.watch(ids["a"]!).pipe(
        Stream.tap((job) => Effect.sync(() => seen.push(job.queuePosition))),
        Stream.take(2),
        Stream.runDrain,
      ),
    );
    await eventually(() => seen.length === 1);
    // The move reads the list once; the next read fails.
    repository.faults.skip = 1;
    repository.faults.fail = 1;
    await move("b", "a");
    await watching;
    expect(seen[1]).toBeGreaterThan(seen[0]!);
  });

  test("the answer holds the place the job moved to", async () => {
    const { jobs, ids } = await waiting("a", "b", "c");
    const first = (await jobs.run((service) => service.get(ids["a"]!))).queuePosition;
    const moved = await jobs.run((service) => service.move(ids["c"]!, ids["a"]!));
    expect(moved.queuePosition).toBe(first);
    expect(moved).toEqual(await jobs.run((service) => service.get(ids["c"]!)));
  });

  test("moving before a job that has started meanwhile goes to the front", async () => {
    const { order, move } = await waiting("a", "b", "c");
    await move("c", "run");
    expect(await order()).toEqual(["c", "a", "b"]);
  });

  test("only waiting jobs move, and only before a job there is", async () => {
    const { jobs, ids, order, move } = await waiting("a", "b");
    await jobs.run((service) => service.pause(ids["b"]!));
    for (const name of ["run", "b"]) {
      expect(
        await jobs.run((service) => service.move(ids[name]!, null).pipe(Effect.flip)),
      ).toMatchObject({
        _tag: "InvalidJobState",
      });
    }
    for (const [id, before] of [
      ["gone", null],
      [ids["a"]!, "gone"],
    ] as const) {
      expect(await jobs.run((service) => service.move(id, before).pipe(Effect.flip))).toMatchObject(
        {
          _tag: "JobNotFound",
          id: "gone",
        },
      );
    }
    // Before a paused job, which keeps its place: in front of those after it.
    await move("a", "b");
    expect(await order()).toEqual(["a"]);
  });

  test("a resumed job goes to the end", async () => {
    const { jobs, ids, order } = await waiting("a", "b");
    await jobs.run((service) => service.pause(ids["a"]!));
    await jobs.run((service) => service.resume(ids["a"]!));
    expect(await order()).toEqual(["b", "a"]);
  });

  test("the order survives a restart, after what was running", async () => {
    const { engine, start, jobs, ids, move } = await waiting("a", "b");
    await move("b", "a");
    await jobs.dispose();
    engine.started.length = 0;
    start();
    for (const name of ["run", "b", "a"]) {
      await eventually(() => engine.running.has(ids[name]!));
      engine.complete(ids[name]!);
    }
    expect(engine.started.map((job) => job.jobId)).toEqual([ids["run"]!, ids["b"]!, ids["a"]!]);
  });

  test("a higher number starts more at once; a lower one stops none and starts none until fewer run", async () => {
    const { engine, settings, jobs, ids } = await waiting("a", "b", "c");
    const allow = (simultaneousDownloads: number) => {
      settings.control.current = { ...settings.control.current, simultaneousDownloads };
      return jobs.run((service) => service.settingsChanged);
    };
    await allow(3);
    await eventually(() => engine.running.size === 3);
    await allow(1);
    await Bun.sleep(30);
    expect(engine.running.size).toBe(3);
    for (const name of ["run", "a"]) engine.complete(ids[name]!);
    await eventually(() => engine.running.size === 1);
    await Bun.sleep(30);
    expect([...engine.running.keys()]).toEqual([ids["b"]!]);
    engine.complete(ids["b"]!);
    await eventually(() => engine.running.has(ids["c"]!));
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
    await jobs.run((service) => service.remove(a.id, { deleteFile: false }));
    engine.complete(blocker.id);
    const failed = await jobs.until(b.id, (next) => next.state === "failed");
    expect(failed.error).toContain("cannot be decrypted");
  });
});

describe("sorting into categories", () => {
  /** A finished `name` with its file where the core put it, and the core that ran it. */
  const finished = async (name: string, options: Parameters<typeof setup>[0] = { sort: true }) => {
    const test = setup(options);
    const jobs = test.start();
    const { id } = await test.create(jobs, name);
    await eventually(() => test.engine.running.has(id));
    test.engine.progress(id, { fileName: name, sizeBytes: 5, doneBytes: 5, speedBps: 0 });
    test.engine.complete(id);
    const job = await jobs.until(id, (next) => next.state === "done");
    mkdirSync(join(test.downloadDir, job.folder), { recursive: true });
    writeFileSync(join(test.downloadDir, job.folder, name), "bytes");
    return { ...test, jobs, id, job };
  };

  test("a job gets its category from its address, then its file's name, and its folder when done", async () => {
    const { engine, start, create } = setup({ sort: true });
    const jobs = start();
    const job = await create(jobs, "get.zip?id=1");
    expect(job).toMatchObject({ category: "compressed", folder: "" });
    await eventually(() => engine.running.has(job.id));
    engine.progress(job.id, { fileName: "film.mkv", sizeBytes: 9, doneBytes: 1, speedBps: 1 });
    expect(await jobs.until(job.id, (next) => next.doneBytes === 1)).toMatchObject({
      category: "video",
      folder: "",
    });
    engine.complete(job.id);
    expect(await jobs.until(job.id, (next) => next.state === "done")).toMatchObject({
      category: "video",
      folder: "Video",
      fileName: "film.mkv",
    });
  });

  test("with sorting off the category is told all the same, and the file stays in the download folder", async () => {
    const { job } = await finished("film.mkv", { sort: false });
    expect(job).toMatchObject({ category: "video", folder: "" });
  });

  test("a chosen category stays, whatever the file is", async () => {
    const { engine, repository, start, create } = setup({ sort: true });
    const jobs = start();
    const job = await create(jobs, "a.zip", { category: "documents" });
    expect(job.category).toBe("documents");
    await eventually(() => engine.running.has(job.id));
    engine.progress(job.id, { fileName: "film.mkv", sizeBytes: 9, doneBytes: 1, speedBps: 1 });
    await jobs.until(job.id, (next) => next.doneBytes === 1);
    engine.complete(job.id);
    expect(await jobs.until(job.id, (next) => next.state === "done")).toMatchObject({
      category: "documents",
      folder: "Documents",
    });
    expect(repository.records.get(job.id)?.categoryChosen).toBe(true);
  });

  test("a category chosen while it runs decides the folder", async () => {
    const { engine, start, create } = setup({ sort: true });
    const jobs = start();
    const { id } = await create(jobs, "film.mkv");
    await eventually(() => engine.running.has(id));
    await jobs.run((service) => service.setCategory(id, "other"));
    engine.progress(id, { fileName: "film.mkv", sizeBytes: 9, doneBytes: 9, speedBps: 1 });
    engine.complete(id);
    expect(await jobs.until(id, (next) => next.state === "done")).toMatchObject({
      category: "other",
      folder: "Other",
    });
  });

  test("a streaming download without a telling name is music or video by what it takes", async () => {
    const { start, create } = setup();
    const jobs = start();
    const audio = { kind: "audio", maxHeight: null } as const;
    expect((await create(jobs, "watch", { engine: "ytdlp", media: audio })).category).toBe("music");
    expect((await create(jobs, "watch", { engine: "ytdlp" })).category).toBe("video");
  });

  test("a job looked up as it starts becomes a video once it is known to be one", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const job = await create(jobs, "watch?v=1", { engine: "auto" });
    expect(job.category).toBe("other");
    await eventually(() => engine.running.has(job.id));
    expect((await jobs.run((service) => service.get(job.id))).category).toBe("video");
  });

  test("a finished file moves with its category, with a counter where its name is taken", async () => {
    const { jobs, id, downloadDir, repository } = await finished("film.mkv");
    mkdirSync(join(downloadDir, "Documents"));
    writeFileSync(join(downloadDir, "Documents", "film.mkv"), "another");
    const moved = await jobs.run((service) => service.setCategory(id, "documents"));
    expect(moved).toMatchObject({
      category: "documents",
      folder: "Documents",
      fileName: "film (1).mkv",
    });
    expect(existsSync(join(downloadDir, "Video", "film.mkv"))).toBe(false);
    expect(existsSync(join(downloadDir, "Documents", "film (1).mkv"))).toBe(true);
    // Removing it deletes that file, not the one that had the name first.
    await jobs.run((service) => service.remove(id, { deleteFile: true }));
    expect(existsSync(join(downloadDir, "Documents", "film (1).mkv"))).toBe(false);
    expect(existsSync(join(downloadDir, "Documents", "film.mkv"))).toBe(true);
    expect(repository.records.has(id)).toBe(false);
  });

  test("a file that is gone, or sorting that is off, changes the category alone", async () => {
    const { jobs, id, downloadDir, settings } = await finished("film.mkv");
    settings.control.current = { ...settings.control.current, sortIntoFolders: false };
    expect(await jobs.run((service) => service.setCategory(id, "music"))).toMatchObject({
      category: "music",
      folder: "Video",
    });
    expect(existsSync(join(downloadDir, "Video", "film.mkv"))).toBe(true);
    settings.control.current = { ...settings.control.current, sortIntoFolders: true };
    rmSync(join(downloadDir, "Video", "film.mkv"));
    expect(await jobs.run((service) => service.setCategory(id, "documents"))).toMatchObject({
      category: "documents",
      folder: "Video",
    });
    expect(existsSync(join(downloadDir, "Documents"))).toBe(false);
  });

  test("a file that can't be moved, or a category that is not there, leaves the job as it was", async () => {
    const { jobs, id, downloadDir } = await finished("film.mkv");
    const refuse = (category: string) =>
      jobs.run((service) => service.setCategory(id, category).pipe(Effect.flip));
    expect((await refuse("gone"))._tag).toBe("CategoryNotFound");
    writeFileSync(join(downloadDir, "Music"), "a file in the way");
    const error = await refuse("music");
    expect(error).toMatchObject({
      _tag: "FileRefused",
      reason: "Could not move the file to the folder Music",
    });
    expect(await jobs.run((service) => service.get(id))).toMatchObject({
      category: "video",
      folder: "Video",
    });
    expect(existsSync(join(downloadDir, "Video", "film.mkv"))).toBe(true);
  });

  test("a move that storage refuses to record is undone", async () => {
    const { jobs, id, downloadDir, repository } = await finished("film.mkv");
    mkdirSync(join(downloadDir, "Music"));
    writeFileSync(join(downloadDir, "Music", "film.mkv"), "another");
    repository.faults.updates = 1;
    await expect(jobs.run((service) => service.setCategory(id, "music"))).rejects.toThrow();
    // Under the name it had, though it got a counter where it went.
    expect(readdirSync(join(downloadDir, "Video"))).toEqual(["film.mkv"]);
    expect(readdirSync(join(downloadDir, "Music"))).toEqual(["film.mkv"]);
    expect(await jobs.run((service) => service.setCategory(id, "music"))).toMatchObject({
      folder: "Music",
      fileName: "film (1).mkv",
    });
  });

  test("a category storage refused with one snapshot is told again with the next", async () => {
    const { engine, repository, start, create } = setup();
    const jobs = start();
    const { id } = await create(jobs, "get.zip");
    await eventually(() => engine.running.has(id));
    const film = { fileName: "film.mkv", sizeBytes: 9, speedBps: 1 };
    repository.faults.updates = 1;
    engine.progress(id, { ...film, doneBytes: 1 });
    engine.progress(id, { ...film, doneBytes: 2 });
    expect((await jobs.until(id, (next) => next.doneBytes === 2)).category).toBe("video");
  });

  test("an outcome recorded late goes to Other when its category was deleted meanwhile", async () => {
    const { categories, engine, repository, start, create } = setup({ sort: true });
    const comics = {
      id: "comics",
      name: "Comics",
      icon: "book",
      extensions: ["cbz"],
      folder: "Comics",
      builtIn: false,
    } as const;
    const builtIn = categories.control.current;
    categories.control.current = [comics, ...builtIn];
    const jobs = start();
    const { id } = await create(jobs, "a.cbz");
    await eventually(() => engine.running.has(id));
    engine.progress(id, { fileName: "a.cbz", sizeBytes: 5, doneBytes: 5, speedBps: 0 });
    await jobs.until(id, (next) => next.doneBytes === 5);
    repository.faults.updates = 1_000_000;
    engine.complete(id);
    await eventually(() => repository.faults.updates < 1_000_000);
    categories.control.current = builtIn;
    repository.faults.updates = 0;
    expect(await jobs.until(id, (next) => next.state === "done")).toMatchObject({
      category: "other",
      folder: "Comics",
      fileName: "a.cbz",
    });
  });

  test("a new job can't name a category that is not there", async () => {
    const { repository, start } = setup();
    const jobs = start();
    const error = await jobs.run((service) =>
      service
        .create(request("http://files.example/a", { category: "gone" }), CREATOR)
        .pipe(Effect.flip),
    );
    expect(error._tag).toBe("CategoryNotFound");
    expect(repository.records.size).toBe(0);
  });
});

describe("a job's log", () => {
  /** The log's texts, oldest first. */
  const textsOf = async (jobs: ReturnType<ReturnType<typeof setup>["start"]>, id: string) =>
    (await jobs.run((service) => service.log(id))).map(({ level, text }) => `${level}: ${text}`);

  test("tells a download's life: added, started, named, paused, resumed and saved", async () => {
    const { engine, start, create } = setup({ sort: true });
    const jobs = start();
    const { id } = await create(jobs, "a");
    await eventually(() => engine.running.has(id));
    engine.progress(id, {
      phase: "downloading",
      fileName: "a.mp4",
      sizeBytes: 10,
      doneBytes: 5,
      speedBps: 1,
    });
    await jobs.until(id, (job) => job.fileName === "a.mp4");
    await jobs.run((service) => service.pause(id));
    await jobs.run((service) => service.resume(id));
    await eventually(() => engine.running.has(id));
    engine.complete(id);
    await jobs.until(id, (job) => job.state === "done");

    const log = await textsOf(jobs, id);
    expect(log.slice(0, 2)).toEqual(["info: Added to the queue", "info: Started"]);
    expect(log.slice(-4)).toEqual([
      "info: Paused",
      "info: Resumed; waiting in the queue",
      "info: Started",
      "info: Saved as Video/a.mp4",
    ]);
    expect(log).toContain("info: Named a.mp4");
    expect(log).toContain("info: Downloading");
  });

  test("keeps an engine's notes and the reason of a failure", async () => {
    const { engine, start, create } = setup();
    const jobs = start();
    const { id } = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(id));
    engine.note(id, "warning", "The site is slow");
    engine.fail(id, "The server answered 404");
    await jobs.until(id, (job) => job.state === "failed");
    expect(await textsOf(jobs, id)).toEqual([
      "info: Added to the queue",
      "info: Started",
      "warning: The site is slow",
      "error: The server answered 404",
    ]);
  });

  test("goes with its job, and storage that refuses it never harms the download", async () => {
    const { engine, repository, start, create } = setup();
    const logs = captureLogs();
    const jobs = start();
    repository.faults.logs = 3;
    const { id } = await create(jobs, "a.bin");
    await eventually(() => engine.running.has(id));
    engine.note(id, "warning", "lost");
    engine.complete(id);
    await jobs.until(id, (job) => job.state === "done");
    expect(logs()).toContain("a log entry was not stored");
    expect(await textsOf(jobs, id)).toEqual(["info: Saved as download"]);

    await jobs.run((service) => service.remove(id, { deleteFile: false }));
    const gone = await jobs.run((service) => Effect.flip(service.log(id)));
    expect(gone._tag).toBe("JobNotFound");
  });
});
