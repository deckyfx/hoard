import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Effect } from "effect";

import { makeCookieCipher } from "../jobs/cookieCipher.ts";

/** The file the stored-cookie secret is kept in, inside the data folder. */
export const SECRET_FILE = "secret.key";

/** The shortest secret accepted, in characters. */
export const MIN_SECRET_LENGTH = 32;

/** The secret that `fromFile` finds, or makes. Never printed. */
const readSecret = (path: string): string => {
  const secret = readFileSync(path, "utf8").trim();
  if (secret.length < MIN_SECRET_LENGTH) {
    // Never replaced silently: a new secret would orphan the stored cookies.
    throw new Error(
      `${path} must hold at least ${MIN_SECRET_LENGTH} characters. Restore it from a backup, or delete it to start with a new secret (cookies of unfinished jobs are then lost).`,
    );
  }
  return secret;
};

/** Where a resolved secret came from. */
export type SecretSource = "HOARD_SECRET" | typeof SECRET_FILE;

/** The most stored cookie blobs the decryption check reads. */
const CHECK_LIMIT = 1000;

/** How many job ids a refusal lists. */
const LISTED_JOBS = 20;

/** What a job id looks like (ours are random UUIDs): safe to print and to paste into SQL. */
const JOB_ID = /^[A-Za-z0-9-]{1,64}$/;

/** A stored cookie blob and the job it belongs to (the id is bound into the encryption). */
interface StoredCookies {
  readonly id: string;
  readonly sealed: Uint8Array;
}

/**
 * Reads the stored cookie blobs, at most `limit`, and how many jobs hold some.
 * Reads only: the file is opened read-only, and nothing is created or migrated, so
 * a missing file, an empty one or an old layout without the column is a store with none.
 */
const readStoredCookies = (
  databasePath: string,
  limit: number,
): { readonly total: number; readonly rows: ReadonlyArray<StoredCookies> } => {
  if (!existsSync(databasePath)) return { total: 0, rows: [] };
  const sqlite = new Database(databasePath, { readonly: true });
  try {
    sqlite.run("PRAGMA busy_timeout = 5000");
    const column = sqlite
      .query<{ found: number }, []>(
        "SELECT count(*) AS found FROM pragma_table_info('jobs') WHERE name = 'cookies'",
      )
      .get();
    if (!column || column.found === 0) return { total: 0, rows: [] };
    const held = sqlite
      .query<{ held: number }, []>("SELECT count(*) AS held FROM jobs WHERE cookies IS NOT NULL")
      .get();
    const rows = sqlite
      .query<{ id: string; cookies: Uint8Array }, [number]>(
        "SELECT id, cookies FROM jobs WHERE cookies IS NOT NULL ORDER BY seq LIMIT ?",
      )
      .all(limit)
      .map((row) => ({ id: row.id, sealed: new Uint8Array(row.cookies) }));
    return { total: held?.held ?? 0, rows };
  } finally {
    sqlite.close();
  }
};

/**
 * How many jobs in the database hold stored (encrypted) cookies. Reads only; see
 * {@link readStoredCookies}.
 *
 * @param databasePath - SQLite file; need not exist.
 */
export const storedCookieCount = (databasePath: string): number =>
  readStoredCookies(databasePath, 0).total;

/**
 * Refuses a secret that cannot read the cookies already stored. Existence of a
 * secret proves nothing: `secret.key` may be obsolete, and `HOARD_SECRET` may differ
 * from the value the cookies were made under. So it decrypts the stored blobs with
 * the real cookie cipher (the one the scheduler uses), reading the database
 * read-only and changing nothing. Run it after resolving the secret and before the
 * job runtime starts, which would otherwise fail those jobs and clear their cookies.
 *
 * At most 1000 blobs are tried, all of them counted, so the work stays small.
 *
 * @param secret - The resolved secret. Never printed.
 * @param source - Where it came from, named in the refusal.
 * @param databasePath - The database; need not exist.
 * @throws Error naming how many jobs cannot be read, the source and both remedies.
 */
export const assertStoredCookiesReadable = async (
  secret: string,
  source: SecretSource,
  databasePath: string,
): Promise<void> => {
  const { total, rows } = readStoredCookies(databasePath, CHECK_LIMIT);
  if (rows.length === 0) return;
  const cipher = await Effect.runPromise(makeCookieCipher(secret));
  const failing: string[] = [];
  for (const row of rows) {
    const readable = await Effect.runPromise(
      cipher.open(row.id, row.sealed).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    );
    if (!readable) failing.push(row.id);
  }
  if (failing.length === 0) return;
  const unreadable = failing.length;
  const count =
    total > rows.length
      ? `${unreadable} or more jobs`
      : `${unreadable} job${unreadable === 1 ? "" : "s"}`;
  // Only plain ids are printed, so the list can be pasted into a SQL statement as it is.
  const listed = failing.filter((id) => JOB_ID.test(id)).slice(0, LISTED_JOBS);
  const more = unreadable - listed.length;
  const ids =
    listed.length === 0
      ? ""
      : ` The jobs are: ${listed.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
  const where = source === "HOARD_SECRET" ? "HOARD_SECRET" : `${SECRET_FILE} beside the database`;
  throw new Error(
    `${databasePath} holds stored cookies of ${count} that the secret from ${where} cannot decrypt: it is not the one that encrypted them, or the record is damaged.${ids} Starting would fail those downloads and clear their cookies for good, so Hoard is not starting. Either set HOARD_SECRET to the value they were stored with, or restore the matching ${SECRET_FILE} beside the database from a backup (and unset a HOARD_SECRET that differs). If that secret is gone for good, or a record is damaged, see "Forgot HOARD_SECRET / lost secret.key" in deploy/README.md to clear just those jobs' cookies, or all of them.`,
  );
};

/**
 * The secret that encrypts the stored cookies of unfinished jobs.
 *
 * `HOARD_SECRET` wins when set. Otherwise it is read from `<folder>/secret.key`,
 * made on first start (32 random bytes as hex, mode 0600) and kept: back it up
 * with the database, as without it those cookies cannot be read.
 *
 * A new secret is only made for a store with no stored cookies. When some are
 * there and no secret is, a new one would orphan them (the scheduler fails those
 * jobs and clears their cookies, which nothing can bring back), so this throws.
 *
 * @param fromEnv - `HOARD_SECRET`, already checked for its length; `undefined` when unset.
 * @param folder - The data folder, the one holding the database.
 * @param databasePath - The database, read (never changed) before a secret is made.
 */
export const resolveSecret = (
  fromEnv: string | undefined,
  folder: string,
  databasePath: string,
): string => {
  if (fromEnv !== undefined) return fromEnv;
  const path = join(folder, SECRET_FILE);
  if (existsSync(path)) return readSecret(path);
  const orphaned = storedCookieCount(databasePath);
  if (orphaned > 0) {
    throw new Error(
      `${databasePath} holds the stored cookies of ${orphaned} job${orphaned === 1 ? "" : "s"}, but there is no secret to read them with: HOARD_SECRET is not set and ${path} does not exist. A new secret would lose those cookies for good, so Hoard is not starting. Set HOARD_SECRET to the value it had, or restore ${SECRET_FILE} beside the database from a backup.`,
    );
  }
  mkdirSync(folder, { recursive: true });
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  try {
    writeFileSync(path, `${secret}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    // Another start made it first: theirs is the one in use.
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return readSecret(path);
    }
    throw error;
  }
  chmodSync(path, 0o600);
  return secret;
};
