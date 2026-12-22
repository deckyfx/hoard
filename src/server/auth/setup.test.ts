import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import nodeCrypto from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Effect } from "effect";

import { envConfig } from "../../env-config.ts";
import { closeDatabase, openDatabase } from "../db/database.ts";
import { makeCookieCipher } from "../jobs/cookieCipher.ts";
import {
  assertStoredCookiesReadable,
  resolveSecret,
  SECRET_FILE,
  storedCookieCount,
} from "./secret-file.ts";
import { SETUP_KEY_FILE, SetupKey, settleSetupKey } from "./setup-key.ts";

const folders: string[] = [];
const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
  for (const folder of folders.splice(0)) {
    chmodSync(folder, 0o700);
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A data folder of its own. */
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), "hoard-key-"));
  folders.push(made);
  return made;
};

/** The permission bits of a file. */
/** File modes mean nothing on Windows, which Hoard does not run on, so tests of them are POSIX-only. */
const WINDOWS = process.platform === "win32";

const mode = (path: string): number => statSync(path).mode & 0o777;

describe("the setup key", () => {
  test.skipIf(WINDOWS)("is 24 random URL-safe bytes, in the file with mode 0600", () => {
    const dir = folder();
    const setup = new SetupKey(dir);
    const key = setup.issue();
    expect(key).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const path = join(dir, SETUP_KEY_FILE);
    expect(setup.path).toBe(path);
    expect(mode(path)).toBe(0o600);
    expect(Bun.file(path).size).toBe(key.length + 1);
  });

  test.skipIf(WINDOWS)(
    "keeps mode 0600 under a permissive umask and over an older, wider file",
    async () => {
      const dir = folder();
      const path = join(dir, SETUP_KEY_FILE);
      writeFileSync(path, "old\n", { mode: 0o644 });
      chmodSync(path, 0o644);
      const before = process.umask(0);
      restores.push(() => void process.umask(before));
      const key = new SetupKey(dir).issue();
      expect(mode(path)).toBe(0o600);
      expect(await Bun.file(path).text()).toBe(`${key}\n`);
    },
  );

  test("a new start replaces the key and its file, and the old key never works again", async () => {
    const dir = folder();
    const first = new SetupKey(dir);
    const oldKey = first.issue();
    const second = new SetupKey(dir);
    const newKey = second.issue();
    expect(newKey).not.toBe(oldKey);
    expect(await Bun.file(join(dir, SETUP_KEY_FILE)).text()).toBe(`${newKey}\n`);
    expect(second.matches(oldKey)).toBe(false);
    expect(second.matches(newKey)).toBe(true);
  });

  test("is made in a data folder that does not exist yet", () => {
    const dir = join(folder(), "nested", "data");
    new SetupKey(dir).issue();
    expect(existsSync(join(dir, SETUP_KEY_FILE))).toBe(true);
  });

  test("is compared through a constant-time comparison of equal-length digests", () => {
    const compare = spyOn(nodeCrypto, "timingSafeEqual");
    restores.push(() => compare.mockRestore());
    const setup = new SetupKey(null);
    const key = setup.issue();
    expect(setup.matches(key)).toBe(true);
    expect(setup.matches("short")).toBe(false);
    expect(setup.matches(`${key}${key}`)).toBe(false);
    expect(compare).toHaveBeenCalledTimes(3);
    for (const [left, right] of compare.mock.calls) {
      expect(left.byteLength).toBe(32);
      expect(right.byteLength).toBe(32);
    }
  });

  test("nothing matches before a key is issued or after it is retired", () => {
    const setup = new SetupKey(null);
    expect(setup.matches("")).toBe(false);
    expect(setup.matches("anything")).toBe(false);
    const key = setup.issue();
    expect(setup.retire()).toBe(true);
    expect(setup.matches(key)).toBe(false);
  });

  test("retiring removes the file, and says when it could not", () => {
    const dir = folder();
    const setup = new SetupKey(dir);
    setup.issue();
    expect(setup.retire()).toBe(true);
    expect(existsSync(join(dir, SETUP_KEY_FILE))).toBe(false);
    // Nothing to remove is not a failure.
    expect(setup.retire()).toBe(true);

    setup.issue();
    chmodSync(dir, 0o500);
    const removed = setup.retire();
    chmodSync(dir, 0o700);
    // A folder that is not writable cannot be told apart from a writable one when running as root.
    const uid = process.getuid?.();
    if (uid !== undefined && uid !== 0) expect(removed).toBe(false);
    expect(setup.matches("anything")).toBe(false);
  });
});

describe("settling the key at a start", () => {
  test("with no admin: issues a key, announces it once with where the file is", () => {
    const dir = folder();
    const setup = new SetupKey(dir);
    const text = settleSetupKey(setup, false) ?? "";
    const key = readKey(dir);
    expect(text).toContain(key);
    expect(text).toContain("/setup#key=");
    expect(text).toContain(join(dir, SETUP_KEY_FILE));
    expect(setup.matches(key)).toBe(true);
  });

  test("each start with no admin gives a new key", () => {
    const dir = folder();
    settleSetupKey(new SetupKey(dir), false);
    const first = readKey(dir);
    settleSetupKey(new SetupKey(dir), false);
    expect(readKey(dir)).not.toBe(first);
  });

  test("with an admin: no key, a leftover file removed, nothing to print", () => {
    const dir = folder();
    const earlier = new SetupKey(dir);
    const key = earlier.issue();
    const setup = new SetupKey(dir);
    expect(settleSetupKey(setup, true)).toBeNull();
    expect(existsSync(join(dir, SETUP_KEY_FILE))).toBe(false);
    expect(setup.matches(key)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

/** The key in a folder's file. */
const readKey = (dir: string): string => readFileSync(join(dir, SETUP_KEY_FILE), "utf8").trim();

describe("the secret without a .env", () => {
  test.skipIf(WINDOWS)(
    "is made on first use as 32 random bytes of hex, mode 0600, and reused",
    async () => {
      const dir = join(folder(), "data");
      const first = resolveSecret(undefined, dir, join(dir, "hoard.db"));
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      const path = join(dir, SECRET_FILE);
      expect(mode(path)).toBe(0o600);
      expect(await Bun.file(path).text()).toBe(`${first}\n`);
      expect(resolveSecret(undefined, dir, join(dir, "hoard.db"))).toBe(first);
    },
  );

  test("HOARD_SECRET wins and makes no file", () => {
    const dir = folder();
    const fromFile = resolveSecret(undefined, dir, join(dir, "hoard.db"));
    expect(resolveSecret("e".repeat(40), dir, join(dir, "hoard.db"))).toBe("e".repeat(40));
    expect(resolveSecret("e".repeat(40), dir, join(dir, "hoard.db"))).not.toBe(fromFile);
    const other = folder();
    resolveSecret("e".repeat(40), other, join(other, "hoard.db"));
    expect(readdirSync(other)).toEqual([]);
  });

  test("a damaged secret file stops the start instead of being replaced", () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, SECRET_FILE), "short\n");
    expect(() => resolveSecret(undefined, dir, join(dir, "hoard.db"))).toThrow(
      /at least 32 characters/,
    );
    expect(Bun.file(join(dir, SECRET_FILE)).size).toBe(6);
  });

  test("HOARD_SECRET of fewer than 32 characters is refused, and an empty one counts as unset", () => {
    const before = Bun.env["HOARD_SECRET"];
    restores.push(() => {
      if (before === undefined) delete Bun.env["HOARD_SECRET"];
      else Bun.env["HOARD_SECRET"] = before;
    });
    Bun.env["HOARD_SECRET"] = "too-short";
    expect(() => envConfig.HOARD_SECRET).toThrow(/at least 32 characters/);
    Bun.env["HOARD_SECRET"] = "";
    expect(envConfig.HOARD_SECRET).toBeUndefined();
    delete Bun.env["HOARD_SECRET"];
    expect(envConfig.HOARD_SECRET).toBeUndefined();
    Bun.env["HOARD_SECRET"] = "s".repeat(32);
    expect(envConfig.HOARD_SECRET).toBe("s".repeat(32));
  });
});

/**
 * A real database in `dir` with one job per entry of `cookies`: `true` holds
 * stored cookies, `false` has none (a finished job).
 */
const storeWith = (dir: string, cookies: ReadonlyArray<boolean>): string => {
  const path = join(dir, "hoard.db");
  const sqlite = openDatabase(path);
  try {
    cookies.forEach((held, index) => {
      sqlite
        .query(
          `INSERT INTO jobs (id, url, state, tags, done_bytes, speed_bps, created_at, cookies)
           VALUES (?, 'https://example.com/f', 'queued', '[]', 0, 0, '2026-01-01T00:00:00.000Z', ?)`,
        )
        .run(`job-${index}`, held ? new Uint8Array([1, 2, 3]) : null);
    });
  } finally {
    closeDatabase(sqlite);
  }
  return path;
};

/**
 * A real database in `dir` with `count` jobs holding real stored cookies, sealed with
 * the production cipher under `secret`.
 */
const sealedStoreWith = async (dir: string, secret: string, count: number): Promise<string> => {
  const path = join(dir, "hoard.db");
  const cipher = await Effect.runPromise(makeCookieCipher(secret));
  const sqlite = openDatabase(path);
  try {
    for (let index = 0; index < count; index += 1) {
      const sealed = await Effect.runPromise(
        cipher.seal(`sealed-${index}`, [
          {
            domain: "example.com",
            path: "/",
            name: "session",
            value: "never-printed",
            secure: true,
            httpOnly: true,
            hostOnly: true,
          },
        ]),
      );
      sqlite
        .query(
          `INSERT INTO jobs (id, url, state, tags, done_bytes, speed_bps, created_at, cookies)
           VALUES (?, 'https://example.com/f', 'queued', '[]', 0, 0, '2026-01-01T00:00:00.000Z', ?)`,
        )
        .run(`sealed-${index}`, sealed);
    }
  } finally {
    closeDatabase(sqlite);
  }
  return path;
};

/** The refusal of a start, or `""` when it starts. */
const refusal = async (
  secret: string,
  source: "HOARD_SECRET" | "secret.key",
  path: string,
): Promise<string> => {
  try {
    await assertStoredCookiesReadable(secret, source, path);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "refused";
  }
};

describe("the secret must decrypt the stored cookies", () => {
  const stored = "a".repeat(40);
  const other = "b".repeat(40);

  test("an obsolete secret.key with cookies made under another secret refuses, naming count, source and remedies", async () => {
    const dir = folder();
    const path = await sealedStoreWith(dir, other, 2);
    writeFileSync(join(dir, SECRET_FILE), `${stored}\n`);
    // The file exists and is long enough: the old existence test would have accepted it.
    const secret = resolveSecret(undefined, dir, path);
    const message = await refusal(secret, "secret.key", path);
    expect(message).toContain("2 jobs");
    expect(message).toContain("secret.key");
    expect(message).toContain("set HOARD_SECRET to the value they were stored with");
    expect(message).toContain("restore the matching secret.key");
    expect(message).toContain("Forgot HOARD_SECRET / lost secret.key");
    expect(message).not.toContain(stored);
    expect(message).not.toContain(other);
    expect(message).not.toContain("never-printed");
  });

  test("a HOARD_SECRET that differs from the stored one refuses", async () => {
    const dir = folder();
    const path = await sealedStoreWith(dir, stored, 1);
    const message = await refusal(other, "HOARD_SECRET", path);
    expect(message).toContain("1 job ");
    expect(message).toContain("from HOARD_SECRET");
  });

  test("the right HOARD_SECRET, or the right secret.key, starts", async () => {
    const dir = folder();
    const path = await sealedStoreWith(dir, stored, 3);
    expect(await refusal(resolveSecret(stored, dir, path), "HOARD_SECRET", path)).toBe("");
    writeFileSync(join(dir, SECRET_FILE), `${stored}\n`);
    expect(await refusal(resolveSecret(undefined, dir, path), "secret.key", path)).toBe("");
  });

  test("a store with no cookies starts, a new store still gets a secret.key, and nothing is changed", async () => {
    const dir = folder();
    const path = storeWith(dir, [false, false]);
    const before = Bun.file(path).size;
    const secret = resolveSecret(undefined, dir, path);
    expect(await refusal(secret, "secret.key", path)).toBe("");
    expect(Bun.file(path).size).toBe(before);
    const fresh = folder();
    const made = resolveSecret(undefined, fresh, join(fresh, "hoard.db"));
    expect(await refusal(made, "secret.key", join(fresh, "hoard.db"))).toBe("");
    expect(readFileSync(join(fresh, SECRET_FILE), "utf8")).toBe(`${made}\n`);
  });

  test("checks at most 1000 jobs, and says there may be more", async () => {
    const dir = folder();
    const path = await sealedStoreWith(dir, stored, 1001);
    expect(await refusal(other, "HOARD_SECRET", path)).toContain("1000 or more jobs");
    expect(await refusal(stored, "HOARD_SECRET", path)).toBe("");
  });

  test("names the failing jobs by id, at most 20, then how many more, and nothing secret", async () => {
    const dir = folder();
    const path = await sealedStoreWith(dir, other, 25);
    const message = await refusal(stored, "HOARD_SECRET", path);
    const listed = /The jobs are: (.*?)\. Starting/.exec(message)?.[1] ?? "";
    expect(listed.endsWith(", and 5 more")).toBe(true);
    expect(listed.split(", ").slice(0, -1)).toEqual(
      Array.from({ length: 20 }, (_, index) => `sealed-${index}`),
    );
    expect(message).toContain("25 jobs");
    expect(message).not.toContain("sealed-20");
    expect(message).not.toContain(stored);
    expect(message).not.toContain(other);
    expect(message).not.toContain("never-printed");
    // Few failures: a plain list, with no "more".
    const few = await sealedStoreWith(folder(), other, 2);
    expect(await refusal(stored, "HOARD_SECRET", few)).toContain(
      "The jobs are: sealed-0, sealed-1. ",
    );
  });

  test("lists only plain ids, so the list can be pasted into SQL", async () => {
    const dir = folder();
    const path = join(dir, "hoard.db");
    const sqlite = openDatabase(path);
    try {
      for (const id of ["plain-id", "x'); DROP TABLE jobs; --"]) {
        sqlite
          .query(
            `INSERT INTO jobs (id, url, state, tags, done_bytes, speed_bps, created_at, cookies)
             VALUES (?, 'https://example.com/f', 'queued', '[]', 0, 0, '2026-01-01T00:00:00.000Z', ?)`,
          )
          .run(id, new Uint8Array([1, 2, 3]));
      }
    } finally {
      closeDatabase(sqlite);
    }
    const message = await refusal(stored, "HOARD_SECRET", path);
    expect(message).toContain("2 jobs");
    expect(message).toContain("The jobs are: plain-id, and 1 more.");
    expect(message).not.toContain("DROP TABLE");
  });

  test("counts every undecryptable job, and leaves the database as it was", async () => {
    const dir = folder();
    const path = await sealedStoreWith(dir, stored, 3);
    const before = readFileSync(path);
    expect(await refusal(other, "HOARD_SECRET", path)).toContain("3 jobs");
    expect(storedCookieCount(path)).toBe(3);
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});

describe("the secret and the stored cookies", () => {
  test("a new store, with no file or an empty one, gets a new secret", () => {
    const missing = folder();
    expect(resolveSecret(undefined, missing, join(missing, "hoard.db"))).toMatch(/^[0-9a-f]{64}$/);
    const empty = folder();
    writeFileSync(join(empty, "hoard.db"), "");
    expect(resolveSecret(undefined, empty, join(empty, "hoard.db"))).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a store whose jobs hold no cookies gets a new secret", () => {
    const dir = folder();
    const path = storeWith(dir, [false, false]);
    expect(resolveSecret(undefined, dir, path)).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(dir, SECRET_FILE))).toBe(true);
  });

  test("cookies and no secret: refuses, naming the count and both remedies, and changes nothing", () => {
    const dir = folder();
    const path = storeWith(dir, [true, false, true]);
    // SQLite's own -wal and -shm files may appear beside any database that is read.
    const files = () => readdirSync(dir).filter((name) => !/-(wal|shm)$/.test(name));
    const before = files().sort();
    let message = "";
    try {
      resolveSecret(undefined, dir, path);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("2 jobs");
    expect(message).toContain("HOARD_SECRET");
    expect(message).toContain(SECRET_FILE);
    expect(existsSync(join(dir, SECRET_FILE))).toBe(false);
    // Nothing made, nothing changed: the cookies are still there for the right secret.
    expect(files().sort()).toEqual(before);
    expect(storedCookieCount(path)).toBe(2);
  });

  test("one job is named in the singular", () => {
    const dir = folder();
    const path = storeWith(dir, [true]);
    expect(() => resolveSecret(undefined, dir, path)).toThrow(/cookies of 1 job,/);
  });

  test("the same store starts with its secret.key, which is kept as it is", () => {
    const dir = folder();
    const path = storeWith(dir, [true]);
    writeFileSync(join(dir, SECRET_FILE), `${"k".repeat(40)}\n`);
    expect(resolveSecret(undefined, dir, path)).toBe("k".repeat(40));
    expect(readFileSync(join(dir, SECRET_FILE), "utf8")).toBe(`${"k".repeat(40)}\n`);
  });

  test("the same store starts with HOARD_SECRET, and makes no file", () => {
    const dir = folder();
    const path = storeWith(dir, [true]);
    expect(resolveSecret("e".repeat(40), dir, path)).toBe("e".repeat(40));
    expect(existsSync(join(dir, SECRET_FILE))).toBe(false);
  });

  test("a store of an older layout, with no cookies column, counts none", () => {
    const dir = folder();
    const path = join(dir, "hoard.db");
    const sqlite = new Database(path);
    sqlite.run("CREATE TABLE jobs (id text)");
    sqlite.close();
    expect(storedCookieCount(path)).toBe(0);
  });
});

/**
 * Starts the server entry as its own process, away from the project's files: Bun
 * reads `.env` from the working directory, and the owner's `.env` holds a
 * `HOARD_SECRET`, which would hide the very absence these tests need. So it runs in a
 * folder of its own and is told not to read env files at all.
 */
const spawnHoard = (
  args: ReadonlyArray<string>,
  env: Record<string, string>,
  cwd: string,
  extra: { readonly timeout?: number } = {},
) =>
  Bun.spawn(["bun", "--no-env-file", resolve(import.meta.dir, "../index.ts"), ...args], {
    env,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    ...extra,
  });

describe("the command line without a secret", () => {
  test("admin and key commands run and make neither a secret nor a setup key", async () => {
    const dir = folder();
    const env = { PATH: Bun.env["PATH"] ?? "", DATABASE_PATH: join(dir, "hoard.db") };
    for (const args of [
      ["admin", "list"],
      ["key", "list"],
    ]) {
      const run = spawnHoard(args, env, dir);
      expect(await run.exited).toBe(0);
    }
    expect(existsSync(join(dir, SECRET_FILE))).toBe(false);
    expect(existsSync(join(dir, SETUP_KEY_FILE))).toBe(false);
  });

  test("serving a store with stored cookies and no secret stops; the commands still run", async () => {
    const dir = folder();
    const path = storeWith(dir, [true]);
    const env = {
      PATH: Bun.env["PATH"] ?? "",
      DATABASE_PATH: path,
      DOWNLOAD_DIR: join(dir, "downloads"),
      SERVER_PORT: "0",
    };
    // A start that is not refused would listen for ever: the timeout ends it, and fails the test.
    const serve = spawnHoard([], env, dir, { timeout: 20_000 });
    expect(await serve.exited).toBe(1);
    const said = await new Response(serve.stderr).text();
    expect(said).toContain("1 job");
    expect(said).toContain("HOARD_SECRET");
    expect(existsSync(join(dir, SECRET_FILE))).toBe(false);
    expect(existsSync(join(dir, SETUP_KEY_FILE))).toBe(false);
    const list = spawnHoard(["key", "list"], env, dir);
    expect(await list.exited).toBe(0);
    expect(existsSync(join(dir, SECRET_FILE))).toBe(false);
  });

  test("serving with a secret that cannot decrypt the stored cookies stops and changes nothing", async () => {
    const dir = folder();
    const stored = "c".repeat(40);
    const path = await sealedStoreWith(dir, stored, 2);
    const env = {
      PATH: Bun.env["PATH"] ?? "",
      DATABASE_PATH: path,
      DOWNLOAD_DIR: join(dir, "downloads"),
      SERVER_PORT: "0",
    };
    const before = readFileSync(path);
    // An obsolete secret.key that exists and is long enough, and a different HOARD_SECRET.
    writeFileSync(join(dir, SECRET_FILE), `${"d".repeat(40)}\n`);
    const attempts: Array<Record<string, string>> = [env, { ...env, HOARD_SECRET: "e".repeat(40) }];
    for (const attempt of attempts) {
      const serve = spawnHoard([], attempt, dir, { timeout: 20_000 });
      expect(await serve.exited).toBe(1);
      const said = await new Response(serve.stderr).text();
      expect(said).toContain("2 jobs");
      expect(said).toContain("cannot decrypt");
      expect(said).not.toContain("d".repeat(40));
      expect(said).not.toContain("e".repeat(40));
      expect(said).not.toContain(stored);
    }
    expect(readFileSync(join(dir, SECRET_FILE), "utf8")).toBe(`${"d".repeat(40)}\n`);
    expect(existsSync(join(dir, SETUP_KEY_FILE))).toBe(false);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  /** A port nothing listens on right now. */
  const freePort = (): number => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port ?? 0;
    void probe.stop(true);
    return port;
  };

  // Starting for real needs aria2c: only where one is installed.
  const aria2 = Bun.env["ARIA2C_PATH"] || Bun.which("aria2c") || undefined;
  test.skipIf(aria2 === undefined)(
    "serving with the secret that encrypted the stored cookies starts",
    async () => {
      const dir = folder();
      const stored = "c".repeat(40);
      const path = await sealedStoreWith(dir, stored, 2);
      const env = {
        PATH: Bun.env["PATH"] ?? "",
        DATABASE_PATH: path,
        DOWNLOAD_DIR: join(dir, "downloads"),
        ARIA2C_PATH: aria2 ?? "aria2c",
        SERVER_PORT: String(freePort()),
        HOARD_SECRET: stored,
      };
      const serve = spawnHoard([], env, dir);
      const reader = serve.stdout.getReader();
      const first = await Promise.race([reader.read(), Bun.sleep(15_000).then(() => undefined)]);
      serve.kill();
      await serve.exited;
      const said = first?.value ? new TextDecoder().decode(first.value) : "";
      expect(said).toContain("Hoard listening");
    },
  );

  test("a HOARD_SECRET in an .env file of the working directory does not count", async () => {
    const dir = folder();
    const decoy = folder();
    // What the owner's own project folder has: a valid secret in `.env`.
    writeFileSync(join(decoy, ".env"), `HOARD_SECRET=${"s".repeat(40)}\n`);
    const env = {
      PATH: Bun.env["PATH"] ?? "",
      DATABASE_PATH: storeWith(dir, [true]),
      DOWNLOAD_DIR: join(dir, "downloads"),
      SERVER_PORT: "0",
    };
    const serve = spawnHoard([], env, decoy, { timeout: 20_000 });
    expect(await serve.exited).toBe(1);
    expect(await new Response(serve.stderr).text()).toContain("HOARD_SECRET");
    expect(existsSync(join(dir, SECRET_FILE))).toBe(false);
  });
});
