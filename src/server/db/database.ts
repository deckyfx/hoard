import { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

import { migrateDatabase } from "./migrate.ts";

/** How long to wait for another process to finish writing. */
const BUSY_TIMEOUT_MS = 5_000;

/** How long to wait for another process to finish migrating. */
const MIGRATION_TIMEOUT_MS = 60_000;

/**
 * Runs `run` while no other Hoard process is inside this function for the same
 * database. The lock is SQLite's own, on a side file, so the system releases it
 * even when the holder is killed.
 */
const withMigrationLock = <A>(databasePath: string, run: () => A): A => {
  const lock = new Database(`${databasePath}.lock`);
  try {
    lock.run(`PRAGMA busy_timeout = ${MIGRATION_TIMEOUT_MS}`);
    lock.run("BEGIN EXCLUSIVE");
    return run();
  } finally {
    lock.close();
  }
};

/**
 * Opens the database, creating it and its folder when missing, and migrates it.
 *
 * @param databasePath - SQLite file. New files are readable by the owner only.
 */
export const openDatabase = (databasePath: string): Database => {
  mkdirSync(dirname(databasePath), { recursive: true });
  // Creates the file with a private mode; SQLite gives its side files the same.
  closeSync(openSync(databasePath, "a", 0o600));

  return withMigrationLock(databasePath, () => {
    const sqlite = new Database(databasePath);
    try {
      sqlite.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      sqlite.run("PRAGMA journal_mode = WAL");
      // Deleted cookies are overwritten, not just unlinked.
      sqlite.run("PRAGMA secure_delete = ON");
      migrateDatabase(sqlite, dirname(databasePath));
      return sqlite;
    } catch (error) {
      sqlite.close(true);
      throw error;
    }
  });
};

/** Moves the write-ahead log into the database file and closes it. */
export const closeDatabase = (sqlite: Database): void => {
  try {
    sqlite.run("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    // `true` also finalizes Drizzle's prepared statements; without it the file
    // stays open until they are garbage collected.
    sqlite.close(true);
  }
};
