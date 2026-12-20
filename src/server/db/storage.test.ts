import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readlinkSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { Effect, Logger, Option } from "effect";

import { ApiKeys } from "../ports/ApiKeys.ts";
import { type JobRecord, JobRepository } from "../ports/JobRepository.ts";
import { openDatabase } from "./database.ts";
import { MANIFEST_PATH, renderManifest } from "./embed-migrations.ts";
import { storageLayer } from "./index.ts";
import { makeJobRepository } from "./job-repository.ts";

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hoard-db-"));
  // A folder that does not exist yet, to be created by the Layer.
  databasePath = join(directory, "nested", "hoard.db");
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

/** Opens storage, runs one program and closes it again. */
const run = <A, E>(program: Effect.Effect<A, E, JobRepository | ApiKeys>): Promise<A> =>
  Effect.runPromise(program.pipe(Effect.provide(storageLayer(databasePath), { local: true })));

/** A queued job with cookies, overridden by `fields`. */
const record = (id: string, fields: Partial<JobRecord> = {}): JobRecord => ({
  id,
  url: `https://example.com/${id}`,
  fileName: null,
  state: "queued",
  tags: ["a", "b"],
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  referer: "https://example.com/",
  userAgent: null,
  cookies: new TextEncoder().encode("sealed-cookie-marker"),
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

  test("never changes id or creation time", async () => {
    const updated = await run(
      Effect.gen(function* () {
        const jobs = yield* JobRepository;
        yield* jobs.insert(record("one"));
        // A whole record type-checks as a patch.
        const other = record("two", { createdAt: "2030-01-01T00:00:00.000Z" });
        return yield* jobs.update("one", other);
      }),
    );
    expect(updated.id).toBe("one");
    expect(updated.createdAt).toBe("2026-01-01T00:00:00.000Z");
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
    const { secret, info } = await run(
      ApiKeys.use((keys) => keys.create("chrome", ["jobs:add", "jobs:read", "jobs:add"])),
    );
    expect(secret).toMatch(/^hk_[A-Za-z0-9_-]{43}$/);
    expect(info.scopes).toEqual(["jobs:add", "jobs:read"]);
    expect(info.revokedAt).toBeNull();
    expect(await run(ApiKeys.use((keys) => keys.authenticate(secret)))).toEqual(info);
    expect(await onDisk(secret.slice(3))).toBe(false);
  });

  test("rejects unknown and malformed secrets", async () => {
    for (const secret of ["", "hk_", "hk_unknown", "unknown"]) {
      const error = await run(ApiKeys.use((keys) => keys.authenticate(secret)).pipe(Effect.flip));
      expect(error._tag).toBe("Unauthorized");
    }
  });

  test("never authenticates a revoked key, and frees its name", async () => {
    const first = await run(ApiKeys.use((keys) => keys.create("chrome", ["admin"])));
    const taken = await run(
      ApiKeys.use((keys) => keys.create("chrome", ["admin"])).pipe(Effect.flip),
    );
    expect(taken._tag).toBe("ApiKeyExists");

    expect(await run(ApiKeys.use((keys) => keys.revoke("chrome")))).toBe(true);
    expect(await run(ApiKeys.use((keys) => keys.revoke("chrome")))).toBe(false);
    const second = await run(ApiKeys.use((keys) => keys.create("chrome", ["jobs:read"])));

    const revoked = await run(
      ApiKeys.use((keys) => keys.authenticate(first.secret)).pipe(Effect.flip),
    );
    expect(revoked._tag).toBe("Unauthorized");
    expect((await run(ApiKeys.use((keys) => keys.authenticate(second.secret)))).name).toBe(
      "chrome",
    );

    const list = await run(ApiKeys.use((keys) => keys.list));
    expect(list.map((key) => key.revokedAt !== null)).toEqual([true, false]);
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
    expect(sqlite.query("SELECT count(*) AS n FROM __drizzle_migrations").get()).toEqual({ n: 1 });
    sqlite.close();
  });
});
