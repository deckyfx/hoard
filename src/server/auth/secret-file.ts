import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

/**
 * How many jobs in the database hold stored (encrypted) cookies. Reads only: the
 * file is opened read-only, and nothing is created or migrated, so a missing file,
 * an empty one or an old layout without the column is a store with none.
 *
 * @param databasePath - SQLite file; need not exist.
 */
export const storedCookieCount = (databasePath: string): number => {
  if (!existsSync(databasePath)) return 0;
  const sqlite = new Database(databasePath, { readonly: true });
  try {
    sqlite.run("PRAGMA busy_timeout = 5000");
    const column = sqlite
      .query<{ found: number }, []>(
        "SELECT count(*) AS found FROM pragma_table_info('jobs') WHERE name = 'cookies'",
      )
      .get();
    if (!column || column.found === 0) return 0;
    const held = sqlite
      .query<{ held: number }, []>("SELECT count(*) AS held FROM jobs WHERE cookies IS NOT NULL")
      .get();
    return held?.held ?? 0;
  } finally {
    sqlite.close();
  }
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
