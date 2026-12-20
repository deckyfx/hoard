import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import { embeddedJournal, embeddedSql } from "./embedded-migrations.ts";

/** A migration this build carries, as drizzle records it once applied. */
interface Migration {
  readonly tag: string;
  readonly sql: string;
  readonly when: number;
  readonly hash: string;
}

/** A row of drizzle's `__drizzle_migrations` table. */
interface AppliedRow {
  readonly hash: string;
  /** Declared `numeric`, so normalise before comparing. */
  readonly created_at: number | string;
}

/** The migrations compiled into this build, oldest first. */
const buildMigrations = (): ReadonlyArray<Migration> => {
  const migrations = embeddedJournal.entries.map(({ tag, when }) => {
    const sql = embeddedSql[tag];
    if (sql === undefined) throw new Error(`This build lacks the SQL of migration ${tag}`);
    return { tag, sql, when, hash: new Bun.CryptoHasher("sha256").update(sql).digest("hex") };
  });
  if (migrations.length === 0) throw new Error("No migrations were compiled into this build");
  return migrations;
};

/** What drizzle has recorded in this database, oldest first. */
const appliedRows = (sqlite: Database): ReadonlyArray<AppliedRow> => {
  const table = sqlite
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (table === null) return [];
  return sqlite
    .query<AppliedRow, []>("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at")
    .all();
};

/**
 * The number of migrations still to apply.
 *
 * Drizzle only compares timestamps, so it would silently skip a gap or run an
 * old build against a newer schema. The applied history must therefore be the
 * start of this build's history.
 *
 * @throws When the database does not match this build.
 */
const pendingCount = (sqlite: Database, migrations: ReadonlyArray<Migration>): number => {
  const rows = appliedRows(sqlite);
  rows.forEach((row, index) => {
    const expected = migrations[index];
    if (!expected) {
      throw new Error("The database is newer than this build of Hoard; run the newer build");
    }
    if (row.hash !== expected.hash || Number(row.created_at) !== expected.when) {
      throw new Error(`The database's migration history differs at ${expected.tag}`);
    }
  });
  return migrations.length - rows.length;
};

/**
 * Brings the schema up to date from the SQL inside this build.
 *
 * Drizzle's migrator reads from disk, so the SQL is written to a private folder
 * for as long as it runs. The caller must hold the migration lock.
 *
 * @param sqlite - Open database.
 * @param scratchParent - Writable folder for the temporary files.
 */
export const migrateDatabase = (sqlite: Database, scratchParent: string): void => {
  const migrations = buildMigrations();
  if (pendingCount(sqlite, migrations) === 0) return;

  const folder = mkdtempSync(join(scratchParent, ".migrations-"));
  try {
    mkdirSync(join(folder, "meta"));
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify(embeddedJournal));
    for (const migration of migrations) {
      writeFileSync(join(folder, `${migration.tag}.sql`), migration.sql);
    }
    migrate(drizzle(sqlite), { migrationsFolder: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};
