import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { Cause, Effect, Exit, Logger, Option } from "effect";
import { TestClock } from "effect/testing";

import { LoginFailed } from "../../domain/Auth.ts";
import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { BUILT_IN_CATEGORIES } from "../../domain/Category.ts";
import { LIMITS } from "../../domain/Job.ts";
import { SPEED_LIMIT } from "../../domain/Settings.ts";
import { hashSecret } from "../auth/secret.ts";
import { Admins } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Categories } from "../ports/Categories.ts";
import { type JobRecord, JobRepository } from "../ports/JobRepository.ts";
import { Settings } from "../ports/Settings.ts";
import { openDatabase } from "./database.ts";
import { MANIFEST_PATH, MIGRATIONS_DIR, renderManifest } from "./embed-migrations.ts";
import { type Storage, storageLayer } from "./index.ts";
import { makeJobRepository } from "./job-repository.ts";
import { logText } from "../testing.ts";
import { bestEffort } from "./best-effort.ts";

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hoard-db-"));
  // A folder that does not exist yet, to be created by the Layer.
  databasePath = join(directory, "nested", "hoard.db");
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

/** Opens storage, runs one program and closes it again. */
const run = <A, E>(program: Effect.Effect<A, E, Storage>): Promise<A> =>
  Effect.runPromise(program.pipe(Effect.provide(storageLayer(databasePath), { local: true })));

/** A queued job with cookies, overridden by `fields`. */
const record = (id: string, fields: Partial<JobRecord> = {}): JobRecord => ({
  id,
  url: `https://example.com/${id}`,
  engine: "aria2",
  media: null,
  fileName: null,
  state: "queued",
  category: "documents",
  categoryChosen: true,
  folder: "Documents",
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  referer: "https://example.com/",
  userAgent: null,
  cookies: new TextEncoder().encode("sealed-cookie-marker"),
  createdBy: "laptop",
  createdByKeyId: 1,
  queuePosition: 1,
  ...fields,
});

/** Whether any file of the database holds `text`. */
const onDisk = async (text: string): Promise<boolean> => {
  const folder = join(directory, "nested");
  for (const name of readdirSync(folder)) {
    const content = Buffer.from(await Bun.file(join(folder, name)).arrayBuffer());
    if (content.includes(text)) return true;
  }
  return false;
};

describe("JobRepository", () => {
  test("keeps every field across close and reopen", async () => {
    const stored = record("one", { sizeBytes: 5_000_000_000, fileName: "one.bin" });
    await run(JobRepository.use((jobs) => jobs.insert(stored)));

    const found = await run(JobRepository.use((jobs) => jobs.find("one")));
    expect(Option.getOrThrow(found)).toEqual(stored);
    expect(Option.isNone(await run(JobRepository.use((jobs) => jobs.find("two"))))).toBe(true);
  });

  test("keeps a yt-dlp job's engine and choices, in finding and listing", async () => {
    const media = { kind: "video", maxHeight: 720 } as const;
    const stored = record("stream", { engine: "ytdlp", media });
    await run(JobRepository.use((jobs) => jobs.insert(stored)));

    const found = await run(JobRepository.use((jobs) => jobs.find("stream")));
    expect(Option.getOrThrow(found)).toMatchObject({ engine: "ytdlp", media });
    const listed = await run(JobRepository.use((jobs) => jobs.list));
    expect(listed.find((job) => job.id === "stream")).toMatchObject({ engine: "ytdlp", media });
  });

  test("settles an auto job's engine and choices, subtitles included", async () => {
    await run(JobRepository.use((jobs) => jobs.insert(record("auto", { engine: "auto" }))));
    const media = {
      kind: "video",
      maxHeight: null,
      subtitles: [{ lang: "en", auto: true }],
    } as const;
    const settled = await run(
      JobRepository.use((jobs) => jobs.update("auto", { engine: "ytdlp", media })),
    );
    expect(settled).toMatchObject({ engine: "ytdlp", media });
    const found = await run(JobRepository.use((jobs) => jobs.find("auto")));
    expect(Option.getOrThrow(found)).toMatchObject({ engine: "ytdlp", media });
  });

  test("lists oldest first, in insertion order when times are equal", async () => {
    const list = await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        yield* jobs.insert(record("late", { createdAt: "2026-02-01T00:00:00.000Z" }));
        yield* jobs.insert(record("z"));
        yield* jobs.insert(record("a"));
        return yield* jobs.list;
      }),
    );
    expect(list.map((job) => job.id)).toEqual(["z", "a", "late"]);
  });

  test("changes only the patched fields, and persists them", async () => {
    await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        yield* jobs.insert(record("one"));
        const updated = yield* jobs.update("one", { state: "done", cookies: null, doneBytes: 7 });
        expect(updated).toEqual(record("one", { state: "done", cookies: null, doneBytes: 7 }));
        expect(yield* jobs.update("one", {})).toEqual(updated);
      }),
    );
    const found = await run(JobRepository.use((jobs) => jobs.find("one")));
    expect(Option.getOrThrow(found).state).toBe("done");
    expect(Option.getOrThrow(found).cookies).toBeNull();
  });

  test("never changes id, creation time or creator", async () => {
    const updated = await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        yield* jobs.insert(record("one"));
        // A whole record type-checks as a patch.
        const other = record("two", {
          createdAt: "2030-01-01T00:00:00.000Z",
          createdBy: "dashboard",
          createdByKeyId: null,
          queuePosition: 1,
        });
        return yield* jobs.update("one", other);
      }),
    );
    expect(updated.id).toBe("one");
    expect(updated.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(updated).toMatchObject({ createdBy: "laptop", createdByKeyId: 1 });
    expect(updated.url).toBe("https://example.com/two");
  });

  test("fails with JobNotFound for an unknown id", async () => {
    for (const patch of [{}, { doneBytes: 1 }]) {
      const error = await run(
        JobRepository.use((jobs) => jobs.update("none", patch)).pipe(Effect.flip),
      );
      expect(error._tag).toBe("JobNotFound");
    }
  });

  test("leaves no trace of deleted cookies on disk", async () => {
    await run(JobRepository.use((jobs) => jobs.insert(record("one"))));
    expect(await onDisk("sealed-cookie-marker")).toBe(true);

    await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        yield* jobs.update("one", { cookies: null });
        // Already gone while the server keeps the database open.
        expect(yield* Effect.promise(() => onDisk("sealed-cookie-marker"))).toBe(false);
      }),
    );
  });

  test("removes a job with its cookies, leaving no trace on disk", async () => {
    await run(JobRepository.use((jobs) => jobs.insert(record("one"))));
    await run(JobRepository.use((jobs) => jobs.insert(record("two", { cookies: null }))));

    await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        expect(yield* jobs.remove("one")).toBe(true);
        expect(yield* Effect.promise(() => onDisk("sealed-cookie-marker"))).toBe(false);
        expect(yield* jobs.remove("one")).toBe(false);
      }),
    );
    expect((await run(JobRepository.use((jobs) => jobs.list))).map((job) => job.id)).toEqual([
      "two",
    ]);
  });

  test("keeps each job's newest log entries across reopen, and deletes them with the job", async () => {
    const entry = (text: string) =>
      ({ at: "2026-01-01T00:00:00.000Z", level: "info", text }) as const;
    await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        yield* jobs.insert(record("one"));
        yield* jobs.insert(record("two"));
        yield* jobs.appendLog("two", entry("other"));
        for (let index = 0; index < LIMITS.logEntries + 5; index++) {
          yield* jobs.appendLog("one", entry(`entry ${index}`));
        }
      }),
    );
    const log = await run(JobRepository.use((jobs) => jobs.log("one")));
    expect(log).toHaveLength(LIMITS.logEntries);
    expect(log[0]).toMatchObject(entry("entry 5"));
    expect(log.at(-1)).toMatchObject(entry(`entry ${LIMITS.logEntries + 4}`));

    await run(JobRepository.use((jobs) => jobs.remove("one")));
    expect(await run(JobRepository.use((jobs) => jobs.log("one")))).toEqual([]);
    expect(await run(JobRepository.use((jobs) => jobs.log("two")))).toHaveLength(1);
  });

  test("warns when a reader keeps deleted cookies in the write-ahead log", async () => {
    const sqlite = openDatabase(databasePath);
    sqlite.run("PRAGMA busy_timeout = 50");
    const jobs = makeJobRepository(drizzle(sqlite));
    await Effect.runPromise(jobs.insert(record("one")));

    const reader = new Database(databasePath);
    reader.run("BEGIN");
    reader.query("SELECT * FROM jobs").all();
    const warnings: string[] = [];
    const logger = Logger.make(({ message }) => void warnings.push(String(message)));
    const updated = await Effect.runPromise(
      jobs.update("one", { cookies: null }).pipe(Effect.provide(Logger.layer([logger]))),
    );
    reader.close();
    sqlite.close(true);

    expect(updated.cookies).toBeNull();
    expect(warnings).toEqual([expect.stringContaining("write-ahead log")]);
  });

  test("a checkpoint that throws after a committed delete or update never fails it", async () => {
    const sqlite = openDatabase(databasePath);
    const db = drizzle(sqlite);
    const jobs = makeJobRepository(db);
    await Effect.runPromise(jobs.insert(record("one")));
    await Effect.runPromise(jobs.insert(record("two")));
    // Only the checkpoint goes through `db.all`; queries use their builders.
    const checkpoint = spyOn(db, "all").mockImplementation(() => {
      throw Object.assign(new Error("disk I/O error near sealed-cookie-marker"), {
        code: "SQLITE_IOERR",
      });
    });
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      expect(await Effect.runPromise(jobs.remove("one"))).toBe(true);
      const updated = await Effect.runPromise(jobs.update("two", { cookies: null }));
      expect(updated.cookies).toBeNull();
      expect(checkpoint).toHaveBeenCalledTimes(2);
    } finally {
      error.mockRestore();
      checkpoint.mockRestore();
    }
    expect((await Effect.runPromise(jobs.list)).map((job) => job.id)).toEqual(["two"]);
    sqlite.close(true);
    expect(logText(logged)).toContain("Could not empty the write-ahead log");
    expect(logText(logged)).toContain("SQLITE_IOERR");
    expect(logText(logged)).not.toContain("sealed-cookie-marker");
  });

  test("closes the database with the Layer", async () => {
    await run(JobRepository.use((jobs) => jobs.insert(record("one"))));
    const open = readdirSync("/proc/self/fd").flatMap((fd) => {
      try {
        const target = readlinkSync(`/proc/self/fd/${fd}`);
        return target.startsWith(directory) ? [target] : [];
      } catch {
        return [];
      }
    });
    expect(open).toEqual([]);
  });
});

describe("ApiKeys", () => {
  test("creates a key that authenticates after reopen, storing no secret", async () => {
    const { secret, key } = await run(ApiKeys.use((keys) => keys.create("chrome")));
    expect(secret).toMatch(/^hk_[A-Za-z0-9_-]{43}$/);
    expect(key).toMatchObject({ name: "chrome", lastUsedAt: null });
    const used = await run(ApiKeys.use((keys) => keys.authenticate(secret)));
    expect(used).toEqual({ ...key, lastUsedAt: expect.any(String) });
    expect(await onDisk(secret.slice(3))).toBe(false);
  });

  test("records a use after a successful check, at most once a minute", async () => {
    const { secret } = await run(ApiKeys.use((keys) => keys.create("chrome")));
    const lastUsed = async (when: string) => {
      await run(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(when));
          yield* ApiKeys.use((keys) => keys.authenticate(secret));
        }).pipe(Effect.provide(TestClock.layer())),
      );
      return (await run(ApiKeys.use((keys) => keys.list)))[0]?.lastUsedAt;
    };
    expect(await lastUsed("2026-03-01T00:00:00.000Z")).toBe("2026-03-01T00:00:00.000Z");
    expect(await lastUsed("2026-03-01T00:00:59.000Z")).toBe("2026-03-01T00:00:00.000Z");
    expect(await lastUsed("2026-03-01T00:01:00.000Z")).toBe("2026-03-01T00:01:00.000Z");
  });

  test("a failed use record never fails the check, and is logged without a secret", async () => {
    const { secret } = await run(ApiKeys.use((keys) => keys.create("chrome")));
    // Another connection makes the write fail while every read still works.
    const sqlite = new Database(databasePath);
    sqlite.run(
      `CREATE TRIGGER no_touch BEFORE UPDATE OF last_used_at ON api_keys
       BEGIN SELECT RAISE(ABORT, 'disk I/O error near ${secret}'); END`,
    );
    sqlite.close(true);
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      const info = await run(ApiKeys.use((keys) => keys.authenticate(secret)));
      expect(info).toMatchObject({ name: "chrome", lastUsedAt: null });
    } finally {
      error.mockRestore();
    }
    expect(logText(logged)).toContain("Could not record the use of an API key");
    expect(logText(logged)).not.toContain(secret);
    expect(logText(logged)).not.toContain("disk I/O");
  });

  test("rejects unknown and malformed secrets", async () => {
    for (const secret of ["", "hk_", "hk_unknown", "unknown"]) {
      const error = await run(ApiKeys.use((keys) => keys.authenticate(secret)).pipe(Effect.flip));
      expect(error).toMatchObject({ _tag: "Unauthorized", reason: "key" });
    }
  });

  test("deletes a key: it never authenticates again, is not listed, and frees its name", async () => {
    const first = await run(ApiKeys.use((keys) => keys.create("chrome")));
    const taken = await run(ApiKeys.use((keys) => keys.create("chrome")).pipe(Effect.flip));
    expect(taken._tag).toBe("ApiKeyExists");

    const deleted = await run(ApiKeys.use((keys) => keys.remove("chrome")));
    expect(Option.getOrThrow(deleted)).toEqual(first.key);
    expect(await run(ApiKeys.use((keys) => keys.list))).toEqual([]);
    expect(Option.isNone(await run(ApiKeys.use((keys) => keys.remove("chrome"))))).toBe(true);
    const second = await run(ApiKeys.use((keys) => keys.create("chrome")));
    // A deleted key's id is never given out again, so jobs that name it stay apart.
    expect(second.key.id).toBeGreaterThan(first.key.id);

    const refused = await run(
      ApiKeys.use((keys) => keys.authenticate(first.secret)).pipe(Effect.flip),
    );
    expect(refused._tag).toBe("Unauthorized");
    expect((await run(ApiKeys.use((keys) => keys.authenticate(second.secret)))).name).toBe(
      "chrome",
    );

    const list = await run(ApiKeys.use((keys) => keys.list));
    expect(list).toEqual([{ ...second.key, lastUsedAt: expect.any(String) }]);
    expect(await onDisk(hashSecret(first.secret))).toBe(false);
  });

  test("a deleted key's id is not reused even when it was the newest", async () => {
    const first = await run(ApiKeys.use((keys) => keys.create("a")));
    await run(ApiKeys.use((keys) => keys.remove("a")));
    const next = await run(ApiKeys.use((keys) => keys.create("a")));
    expect(next.key.id).toBeGreaterThan(first.key.id);
  });
});

describe("The queue's order", () => {
  test("is stored with the jobs, and a job that is gone is skipped", async () => {
    await run(
      JobRepository.use((jobs) =>
        Effect.gen(function* () {
          yield* jobs.insert(record("a", { queuePosition: 1 }));
          yield* jobs.insert(record("b", { queuePosition: 2 }));
          yield* jobs.reorder([
            { id: "a", queuePosition: 2 },
            { id: "gone", queuePosition: 3 },
            { id: "b", queuePosition: 1 },
          ]);
        }),
      ),
    );
    const stored = await run(JobRepository.use((jobs) => jobs.list));
    expect(stored.map((job) => [job.id, job.queuePosition])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
  });
});

describe("Categories", () => {
  const comics = {
    name: "Comics",
    icon: "book",
    extensions: [".CBZ", "cbr"],
    folder: "Comics",
  } as const;

  test("a new database holds the built-in ones, and one made later comes before Other", async () => {
    expect(await run(Categories.use((store) => store.list))).toEqual([...BUILT_IN_CATEGORIES]);
    const made = await run(Categories.use((store) => store.create(comics)));
    expect(made).toMatchObject({ extensions: ["cbz", "cbr"], builtIn: false });
    const listed = await run(Categories.use((store) => store.list));
    expect(listed.at(-2)).toEqual(made);
    expect(listed.at(-1)?.id).toBe("other");
  });

  test("a built-in one changes but stays; what can't be kept changes nothing", async () => {
    const video = BUILT_IN_CATEGORIES[0]!;
    const films = { ...video, name: "Films", folder: "Films" };
    expect(await run(Categories.use((store) => store.update("video", films)))).toEqual(films);
    const refuse = <A>(use: (store: Categories["Service"]) => Effect.Effect<A, { _tag: string }>) =>
      run(Categories.use(use).pipe(Effect.flip));
    expect((await refuse((store) => store.remove("video")))._tag).toBe("CategoryRefused");
    expect((await refuse((store) => store.remove("gone")))._tag).toBe("CategoryNotFound");
    expect((await refuse((store) => store.update("gone", comics)))._tag).toBe("CategoryNotFound");
    expect(await refuse((store) => store.create({ ...comics, extensions: ["mkv"] }))).toMatchObject(
      { _tag: "CategoryRefused", reason: "mkv belongs to Films" },
    );
    expect((await refuse((store) => store.create({ ...comics, folder: "../up" })))._tag).toBe(
      "CategoryRefused",
    );
    expect(await run(Categories.use((store) => store.list))).toHaveLength(
      BUILT_IN_CATEGORIES.length,
    );
  });

  test("deleting one moves its downloads to Other, and leaves their files' folder", async () => {
    const { id } = await run(Categories.use((store) => store.create(comics)));
    await run(
      JobRepository.use((store) =>
        Effect.all([
          store.insert(record("a", { category: id, folder: "Comics" })),
          store.insert(record("b", { category: "video" })),
        ]),
      ),
    );
    await run(Categories.use((store) => store.remove(id)));
    const jobs = await run(JobRepository.use((store) => store.list));
    expect(jobs.map(({ category, folder }) => [category, folder])).toEqual([
      ["other", "Comics"],
      ["video", "Documents"],
    ]);
  });
});

describe("Settings", () => {
  test("start with no speed limit, and keep a change across reopen", async () => {
    expect(await run(Settings.use((settings) => settings.get))).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
    expect(
      await run(Settings.use((settings) => settings.set({ downloadSpeedLimit: 65_536 }))),
    ).toEqual({ downloadSpeedLimit: 65_536, simultaneousDownloads: 3, sortIntoFolders: true });
    expect(await run(Settings.use((settings) => settings.get))).toEqual({
      downloadSpeedLimit: 65_536,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
    await run(Settings.use((settings) => settings.set({ downloadSpeedLimit: null })));
    expect(await run(Settings.use((settings) => settings.get))).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
    // Each setting is saved on its own.
    await run(Settings.use((settings) => settings.set({ simultaneousDownloads: 9 })));
    await run(Settings.use((settings) => settings.set({ downloadSpeedLimit: 2048 })));
    await run(Settings.use((settings) => settings.set({})));
    expect(await run(Settings.use((settings) => settings.get))).toEqual({
      downloadSpeedLimit: 2048,
      simultaneousDownloads: 9,
      sortIntoFolders: true,
    });
    const sqlite = new Database(databasePath);
    expect(sqlite.query("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 1 });
    // One row only, by the table's own rule.
    expect(() => sqlite.run("INSERT INTO settings (id) VALUES (2)")).toThrow();
    sqlite.close();
  });

  test("keep the capture rules tidied across reopen, apart from the rest", async () => {
    expect(await run(Settings.use((settings) => settings.captureRules))).toEqual(
      DEFAULT_CAPTURE_RULES,
    );
    await run(
      Settings.use((settings) =>
        settings.setCaptureRules({ ...DEFAULT_CAPTURE_RULES, fileTypes: [".ZIP", "zip"] }),
      ),
    );
    await run(Settings.use((settings) => settings.set({ simultaneousDownloads: 4 })));
    expect(await run(Settings.use((settings) => settings.captureRules))).toEqual({
      ...DEFAULT_CAPTURE_RULES,
      fileTypes: ["zip"],
    });
  });

  test("refuse a stored limit out of bounds, as a defect, rather than hand it to aria2", async () => {
    await run(Settings.use((settings) => settings.set({ downloadSpeedLimit: SPEED_LIMIT.min })));
    const sqlite = new Database(databasePath);
    sqlite.run("UPDATE settings SET download_speed_limit = 5");
    sqlite.close();
    const exit = await Effect.runPromiseExit(
      Settings.use((settings) => settings.get).pipe(
        Effect.provide(storageLayer(databasePath), { local: true }),
      ),
    );
    // A defect, not a typed failure: what the job core's fallback catches, and
    // how the test fake `memorySettings` fails too.
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(Exit.isFailure(exit) && Cause.hasFails(exit.cause)).toBe(false);
    expect(
      Effect.runSync(
        Settings.use((settings) => settings.set({ downloadSpeedLimit: 5 })).pipe(
          Effect.provide(storageLayer(databasePath), { local: true }),
          Effect.exit,
        ),
      )._tag,
    ).toBe("Failure");
  });

  test("keep the EJS engine apart from the speed limit, QuickJS-NG until one is chosen", async () => {
    expect(await run(Settings.use((settings) => settings.ejsEngine))).toBe("quickjs");
    await run(Settings.use((settings) => settings.set({ downloadSpeedLimit: 65_536 })));
    expect(await run(Settings.use((settings) => settings.setEjsEngine("deno")))).toBe("deno");
    expect(await run(Settings.use((settings) => settings.ejsEngine))).toBe("deno");
    // Saving the speed limit leaves the engine as it is, and the other way round.
    await run(Settings.use((settings) => settings.set({ downloadSpeedLimit: null })));
    expect(await run(Settings.use((settings) => settings.ejsEngine))).toBe("deno");
    await run(Settings.use((settings) => settings.setEjsEngine("quickjs")));
    expect(await run(Settings.use((settings) => settings.get))).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
    // A value edited by hand is a defect, not a runtime yt-dlp is given.
    const sqlite = new Database(databasePath);
    sqlite.run("UPDATE settings SET ejs_engine = 'bun'");
    sqlite.close();
    const exit = await Effect.runPromiseExit(
      Settings.use((settings) => settings.ejsEngine).pipe(
        Effect.provide(storageLayer(databasePath), { local: true }),
      ),
    );
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
  });
});

describe("Admins", () => {
  const PASSWORD = "correct horse battery";

  /** Signs in as `username`. */
  const login = (username = "owner", password = PASSWORD) =>
    Admins.use((admins) => admins.login(username, password));

  test("lists no admin until one is set, and never the hash", async () => {
    expect(await run(Admins.use((admins) => admins.configured))).toBe(false);
    expect(await run(Admins.use((admins) => admins.set("owner", PASSWORD)))).toBe("created");
    expect(await run(Admins.use((admins) => admins.configured))).toBe(true);
    const [admin] = await run(Admins.use((admins) => admins.list));
    expect(Object.keys(admin ?? {}).sort()).toEqual(["createdAt", "updatedAt", "username"]);
    expect(await onDisk(PASSWORD)).toBe(false);
  });

  test("refuses a short or an oversized password", async () => {
    for (const password of ["short", "é".repeat(513)]) {
      const error = await run(
        Admins.use((admins) => admins.set("owner", password)).pipe(Effect.flip),
      );
      expect(error._tag).toBe("InvalidPassword");
    }
    expect(await run(Admins.use((admins) => admins.configured))).toBe(false);
  });

  test("signs in with a token stored only as a hash, and signs out", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    const session = await run(login());
    expect(session.token).toMatch(/^hs_[A-Za-z0-9_-]{43}$/);
    expect(await onDisk(session.token.slice(3))).toBe(false);

    const checked = await run(Admins.use((admins) => admins.authenticate(session.token)));
    expect(checked).toMatchObject({
      username: "owner",
      sessionId: session.sessionId,
      renewed: false,
    });

    const ended = await run(Admins.use((admins) => admins.logout(session.token)));
    expect(Option.getOrThrow(ended).sessionId).toBe(session.sessionId);
    const after = await run(
      Admins.use((admins) => admins.authenticate(session.token)).pipe(Effect.flip),
    );
    expect(after).toMatchObject({ _tag: "Unauthorized", reason: "session" });
  });

  test("gives the same answer for an unknown user and a wrong password", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    for (const [username, password] of [
      ["owner", "wrong password"],
      ["nobody", PASSWORD],
    ] as const) {
      const error = await run(login(username, password).pipe(Effect.flip));
      expect(error).toEqual(new LoginFailed());
    }
  });

  test("a reset changes the password and ends that admin's sessions only", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    await run(Admins.use((admins) => admins.set("helper", PASSWORD)));
    const owner = await run(login());
    const helper = await run(login("helper"));

    expect(await run(Admins.use((admins) => admins.set("owner", "a new password")))).toBe("reset");
    const ended = await run(
      Admins.use((admins) => admins.authenticate(owner.token)).pipe(Effect.flip),
    );
    expect(ended._tag).toBe("Unauthorized");
    expect((await run(Admins.use((admins) => admins.authenticate(helper.token)))).username).toBe(
      "helper",
    );
    expect((await run(login().pipe(Effect.flip)))._tag).toBe("LoginFailed");
    expect((await run(login("owner", "a new password"))).username).toBe("owner");
  });

  test("removes an admin with its sessions, but never the last one", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    await run(Admins.use((admins) => admins.set("helper", PASSWORD)));
    const helper = await run(login("helper"));

    await run(Admins.use((admins) => admins.remove("helper")));
    const ended = await run(
      Admins.use((admins) => admins.authenticate(helper.token)).pipe(Effect.flip),
    );
    expect(ended._tag).toBe("Unauthorized");

    const missing = await run(Admins.use((admins) => admins.remove("helper")).pipe(Effect.flip));
    expect(missing._tag).toBe("AdminNotFound");
    const last = await run(Admins.use((admins) => admins.remove("owner")).pipe(Effect.flip));
    expect(last._tag).toBe("LastAdmin");
    expect(await run(Admins.use((admins) => admins.configured))).toBe(true);
  });

  test("renews a session on use at most once a day, and ends it after 30 days unused", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    const day = 24 * 60 * 60 * 1000;
    const start = Date.parse("2026-03-01T00:00:00.000Z");
    const { token } = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        return yield* login();
      }).pipe(Effect.provide(TestClock.layer())),
    );
    const checkAt = (millis: number) =>
      run(
        Effect.gen(function* () {
          yield* TestClock.setTime(millis);
          return yield* Admins.use((admins) => admins.authenticate(token));
        }).pipe(Effect.provide(TestClock.layer())),
      );

    expect((await checkAt(start + day - 1)).renewed).toBe(false);
    const renewed = await checkAt(start + day);
    expect(renewed.renewed).toBe(true);
    expect(renewed.expiresAt).toBe(new Date(start + 31 * day).toISOString());
    expect((await checkAt(start + day + 1000)).renewed).toBe(false);

    const expired = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(start + 31 * day);
        return yield* Admins.use((admins) => admins.authenticate(token));
      }).pipe(Effect.provide(TestClock.layer()), Effect.flip),
    );
    expect(expired).toMatchObject({ _tag: "Unauthorized", reason: "session" });
  });

  test("a failed renewal never fails a valid session, and is logged without a secret", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    const day = 24 * 60 * 60 * 1000;
    const start = Date.parse("2026-03-01T00:00:00.000Z");
    const { token } = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        return yield* login();
      }).pipe(Effect.provide(TestClock.layer())),
    );
    // Another connection makes the renewal write fail while every read still works.
    const sqlite = new Database(databasePath);
    sqlite.run(
      `CREATE TRIGGER no_renew BEFORE UPDATE OF expires_at ON sessions
       BEGIN SELECT RAISE(ABORT, 'disk I/O error near ${token}'); END`,
    );
    sqlite.close(true);
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      const session = await run(
        Effect.gen(function* () {
          yield* TestClock.setTime(start + day);
          return yield* Admins.use((admins) => admins.authenticate(token));
        }).pipe(Effect.provide(TestClock.layer())),
      );
      expect(session).toMatchObject({ username: "owner", renewed: false });
      expect(session.expiresAt).toBe(new Date(start + 30 * day).toISOString());
    } finally {
      error.mockRestore();
    }
    expect(logText(logged)).toContain("Could not renew an admin session");
    expect(logText(logged)).not.toContain(token);
    expect(logText(logged)).not.toContain("disk I/O");
  });

  test("reports each kind of write failure on its own, once a minute", async () => {
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      const failing = (message: string, code?: string) => () => {
        throw Object.assign(new Error(message), code ? { code } : {});
      };
      await run(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-03-01T00:00:00.000Z"));
          yield* bestEffort("do a thing", failing("busy", "SQLITE_BUSY"));
          yield* bestEffort("do a thing", failing("busy again", "SQLITE_BUSY"));
          yield* bestEffort("do a thing", failing("full", "SQLITE_FULL"));
          yield* TestClock.setTime(Date.parse("2026-03-01T00:01:00.000Z"));
          yield* bestEffort("do a thing", failing("busy later", "SQLITE_BUSY"));
        }).pipe(Effect.provide(TestClock.layer())),
      );
    } finally {
      error.mockRestore();
    }
    const lines = logText(logged).split("\n");
    expect(lines.filter((line) => line.includes("SQLITE_BUSY"))).toHaveLength(2);
    expect(lines.filter((line) => line.includes("SQLITE_FULL"))).toHaveLength(1);
    expect(logText(logged)).not.toMatch(/busy again|busy later|full\b(?!\))/);
  });

  test("checks a session without renewing it or deleting it", async () => {
    await run(Admins.use((admins) => admins.set("owner", PASSWORD)));
    const day = 24 * 60 * 60 * 1000;
    const start = Date.parse("2026-03-01T00:00:00.000Z");
    const { token } = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        return yield* login();
      }).pipe(Effect.provide(TestClock.layer())),
    );
    const checkAt = (millis: number) =>
      run(
        Effect.gen(function* () {
          yield* TestClock.setTime(millis);
          return yield* Admins.use((admins) => admins.check(token));
        }).pipe(Effect.provide(TestClock.layer()), Effect.result),
      );
    const original = new Date(start + 30 * day).toISOString();

    // Past the renewal point, where `authenticate` would move the expiry on.
    expect(await checkAt(start + 2 * day)).toMatchObject({
      _tag: "Success",
      success: { username: "owner", expiresAt: original },
    });
    expect(await checkAt(start + 30 * day)).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "Unauthorized", reason: "session" },
    });
    // The failed check deleted nothing, and the expiry never moved.
    const kept = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(start + 2 * day);
        return yield* Admins.use((admins) => admins.authenticate(token));
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(kept.expiresAt).toBe(new Date(start + 32 * day).toISOString());
    expect(kept.renewed).toBe(true);
    const unknown = await run(Admins.use((admins) => admins.check("hs_nope")).pipe(Effect.flip));
    expect(unknown).toMatchObject({ _tag: "Unauthorized", reason: "session" });
  });
});

describe("migrations", () => {
  test("the embedded manifest matches the migrations folder", async () => {
    expect(await Bun.file(MANIFEST_PATH).text()).toBe(await renderManifest());
  });

  test("leave no temporary files, in a database only the owner can read", () => {
    openDatabase(databasePath).close();
    expect(readdirSync(join(directory, "nested")).filter((name) => name.startsWith("."))).toEqual(
      [],
    );
    expect(statSync(databasePath).mode & 0o777).toBe(0o600);
  });

  /** A database migrated by the first `count` migrations only, as an older release left it. */
  const olderDatabase = async (count: number): Promise<Database> => {
    mkdirSync(dirname(databasePath), { recursive: true });
    const folder = mkdtempSync(join(directory, "old-"));
    mkdirSync(join(folder, "meta"));
    const journal: { entries: ReadonlyArray<{ tag: string }> } = await Bun.file(
      join(MIGRATIONS_DIR, "meta", "_journal.json"),
    ).json();
    const entries = journal.entries.slice(0, count);
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const { tag } of entries) {
      copyFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), join(folder, `${tag}.sql`));
    }
    const old = new Database(databasePath);
    migrate(drizzle(old), { migrationsFolder: folder });
    return old;
  };

  test("bring a database from before admins up to date, keeping its keys and jobs", async () => {
    // The first migration alone, as the release before admins left it.
    const old = await olderDatabase(1);
    const secret = "hk_from_the_previous_release";
    old
      .query("INSERT INTO api_keys (name, hash, scopes, created_at) VALUES (?, ?, ?, ?)")
      .run("laptop", hashSecret(secret), '["jobs:add","jobs:read"]', "2026-01-01T00:00:00.000Z");
    old
      .query(
        "INSERT INTO jobs (id, url, state, tags, done_bytes, speed_bps, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)",
      )
      .run("old", "https://example.com/old", "paused", "[]", "2026-01-01T00:00:00.000Z");
    old.close();

    const key = await run(ApiKeys.use((keys) => keys.authenticate(secret)));
    expect(key).toMatchObject({ name: "laptop" });
    const job = Option.getOrThrow(await run(JobRepository.use((jobs) => jobs.find("old"))));
    expect(job).toMatchObject({ state: "paused", createdBy: null, createdByKeyId: null });
    expect(await run(Admins.use((admins) => admins.configured))).toBe(false);

    const sqlite = new Database(databasePath);
    const columns = sqlite.query<{ name: string }, []>("PRAGMA table_info(api_keys)").all();
    sqlite.close();
    expect(columns.map((column) => column.name)).not.toContain("scopes");
  });

  test("bring a database from the release with revoked keys up to date, keeping its jobs but the cancelled ones", async () => {
    // Every migration up to 0001, as release 0.1.0 before key deletion left it.
    const old = await olderDatabase(2);
    const insertKey = old.query(
      "INSERT INTO api_keys (name, hash, created_at, revoked_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
    );
    const at = "2026-01-01T00:00:00.000Z";
    // A revoked key whose name an active key took again, the case a unique name would refuse.
    insertKey.run("laptop", hashSecret("hk_old_laptop"), at, at, null);
    insertKey.run("laptop", hashSecret("hk_new_laptop"), at, null, at);
    insertKey.run("phone", hashSecret("hk_old_phone"), at, at, null);
    insertKey.run("desktop", hashSecret("hk_desktop"), at, null, null);
    // Revoked last, so a purged key holds the highest id (5).
    insertKey.run("tablet", hashSecret("hk_old_tablet"), at, at, null);
    const insertJob = old.query(
      `INSERT INTO jobs (id, url, file_name, state, tags, size_bytes, done_bytes, speed_bps, error,
       created_at, cookies, created_by, created_by_key_id)
       VALUES (?, ?, ?, ?, '["t"]', 10, ?, 0, ?, ?, ?, ?, ?)`,
    );
    const kept = [
      ["done", "a.bin", "done", 10, null, null, "phone", 3],
      ["paused", "b.bin", "paused", 4, null, new Uint8Array([1, 2, 3]), "laptop", 1],
      ["failed", null, "failed", 0, "The server answered 404", null, "laptop", 2],
      ["queued", null, "queued", 0, null, new Uint8Array([4]), null, null],
    ] as const;
    // There is no cancelled state any more: such a job goes.
    const cancelled = ["cancelled", null, "cancelled", 0, null, null, "dashboard", null] as const;
    for (const [id, fileName, state, done, error, cookies, by, keyId] of [...kept, cancelled]) {
      insertJob.run(
        id,
        `https://example.com/${id}`,
        fileName,
        state,
        done,
        error,
        at,
        cookies,
        by,
        keyId,
      );
    }
    old.close();

    const keys = await run(ApiKeys.use((store) => store.list));
    expect(keys.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 2, name: "laptop" },
      { id: 4, name: "desktop" },
    ]);
    expect((await run(ApiKeys.use((store) => store.authenticate("hk_new_laptop")))).id).toBe(2);
    for (const gone of ["hk_old_laptop", "hk_old_phone", "hk_old_tablet"]) {
      const refused = await run(ApiKeys.use((store) => store.authenticate(gone)).pipe(Effect.flip));
      expect(refused._tag).toBe("Unauthorized");
    }
    // A purged key's id is not handed out again, not even the highest one.
    expect((await run(ApiKeys.use((store) => store.create("phone")))).key.id).toBe(6);

    const jobs = await run(JobRepository.use((store) => store.list));
    // They queue in the order they were added.
    expect(jobs.map((job) => job.queuePosition)).toEqual([1, 2, 3, 4]);
    expect(
      jobs.map(({ id, state, fileName, createdBy, createdByKeyId, hasCookies }) => ({
        id,
        state,
        fileName,
        createdBy,
        createdByKeyId,
        hasCookies,
      })),
    ).toEqual(
      kept.map(([id, fileName, state, , , cookies, createdBy, createdByKeyId]) => ({
        id,
        state,
        fileName,
        createdBy,
        createdByKeyId,
        hasCookies: cookies !== null,
      })),
    );
    const paused = Option.getOrThrow(await run(JobRepository.use((store) => store.find("paused"))));
    expect(paused).toMatchObject({
      doneBytes: 4,
      sizeBytes: 10,
      // Told from its name, b.bin; its file is not moved.
      category: "programs",
      categoryChosen: false,
      folder: "",
      cookies: new Uint8Array([1, 2, 3]),
    });
    const failed = Option.getOrThrow(await run(JobRepository.use((store) => store.find("failed"))));
    expect(failed.error).toBe("The server answered 404");
    expect(await run(Settings.use((settings) => settings.get))).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });

    const sqlite = new Database(databasePath);
    const columns = sqlite.query<{ name: string }, []>("PRAGMA table_info(api_keys)").all();
    const taken = () =>
      sqlite.run("INSERT INTO api_keys (name, hash, created_at) VALUES ('desktop', 'x', 'now')");
    expect(columns.map((column) => column.name)).not.toContain("revoked_at");
    expect(taken).toThrow("UNIQUE");
    sqlite.close();
  });

  test("refuse a database newer than the build", () => {
    openDatabase(databasePath).close();
    const sqlite = new Database(databasePath);
    sqlite.run("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('later', 9e12)");
    sqlite.close();
    expect(() => openDatabase(databasePath)).toThrow("newer than this build");
  });

  test("refuse a database with a different history", () => {
    openDatabase(databasePath).close();
    const sqlite = new Database(databasePath);
    sqlite.run("UPDATE __drizzle_migrations SET hash = 'other'");
    sqlite.close();
    expect(() => openDatabase(databasePath)).toThrow("history differs");
  });

  test("run once when processes start together on a new database", async () => {
    const script = `
      import { openDatabase } from ${JSON.stringify(join(import.meta.dir, "database.ts"))};
      openDatabase(${JSON.stringify(databasePath)}).close();
    `;
    const processes = Array.from({ length: 6 }, () =>
      Bun.spawn([process.execPath, "-e", script], { stderr: "pipe" }),
    );
    const results = await Promise.all(
      processes.map(async (child) => [await child.exited, await new Response(child.stderr).text()]),
    );
    expect(results).toEqual(results.map(() => [0, ""]));

    const sqlite = new Database(databasePath);
    expect(sqlite.query("SELECT count(*) AS n FROM __drizzle_migrations").get()).toEqual({
      n: (await Bun.file(join(MIGRATIONS_DIR, "meta", "_journal.json")).json()).entries.length,
    });
    sqlite.close();
  });

  test("give downloads from the release with tags the category their name says", async () => {
    const old = await olderDatabase(7);
    const insert = old.query(
      `INSERT INTO jobs (id, url, file_name, state, engine, media, tags, done_bytes, speed_bps, created_at)
       VALUES (?, 'https://example.com/', ?, 'done', ?, ?, '["t"]', 0, 0, '2026-01-01T00:00:00.000Z')`,
    );
    const cases = [
      ["Film.MKV", "aria2", null, "video"],
      ["a.tar.gz", "aria2", null, "compressed"],
      ["notes", "aria2", null, "other"],
      ["talk", "ytdlp", '{"kind":"audio","maxHeight":null}', "music"],
      [null, "ytdlp", '{"kind":"video","maxHeight":null}', "video"],
      ["mkv", "aria2", null, "other"],
    ] as const;
    cases.forEach(([name, engine, media], index) => insert.run(`j${index}`, name, engine, media));
    old.close();
    const jobs = await run(JobRepository.use((store) => store.list));
    expect(jobs.map((job) => job.category)).toEqual(cases.map(([, , , category]) => category));
    expect(jobs.every((job) => job.folder === "" && !job.categoryChosen)).toBe(true);
  });
});
