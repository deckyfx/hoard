import { sql } from "drizzle-orm";
import { check, customType, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Types only: drizzle-kit loads this file on its own.
import type { JobState } from "../../domain/Job.ts";

/** A blob read back as a plain `Uint8Array`, not a Node `Buffer`. */
const bytes = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "blob",
  fromDriver: (value) => new Uint8Array(value),
});

/** Downloads. Property names match `JobRecord`. */
export const jobs = sqliteTable("jobs", {
  /** Insertion order; breaks ties between equal `createdAt` values. */
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  id: text("id").notNull().unique(),
  url: text("url").notNull(),
  fileName: text("file_name"),
  state: text("state").$type<JobState>().notNull(),
  tags: text("tags", { mode: "json" }).$type<ReadonlyArray<string>>().notNull(),
  sizeBytes: integer("size_bytes"),
  doneBytes: integer("done_bytes").notNull(),
  speedBps: integer("speed_bps").notNull(),
  error: text("error"),
  createdAt: text("created_at").notNull(),
  referer: text("referer"),
  userAgent: text("user_agent"),
  cookies: bytes("cookies"),
  /**
   * Who added the job, for display only: a key name or `dashboard`. `null` for
   * jobs added before this was recorded. Never a reference: a job does not
   * depend on its creator.
   */
  createdBy: text("created_by"),
  /** The creating key's id, without a foreign key, so a reused name is told apart. */
  createdByKeyId: integer("created_by_key_id"),
  /**
   * Identity of the published file, read when it was published, so removing the
   * job deletes only that file. `null` for jobs finished before it was recorded.
   */
  publishedDev: integer("published_dev"),
  publishedIno: integer("published_ino"),
  publishedSize: integer("published_size"),
  publishedMtimeMs: real("published_mtime_ms"),
});

/**
 * API keys. A deleted key's row is gone. `AUTOINCREMENT` keeps its id from being
 * given to a later key, so jobs that name it by `created_by_key_id` stay apart.
 */
export const apiKeys = sqliteTable("api_keys", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  /** SHA-256 of the secret, hex. The secret itself is never stored. */
  hash: text("hash").notNull().unique(),
  createdAt: text("created_at").notNull(),
  /** Written after a successful check, at most once a minute. */
  lastUsedAt: text("last_used_at"),
});

/** The server's settings: one row, `id` 1, made with the defaults when first set. */
export const settings = sqliteTable(
  "settings",
  {
    id: integer("id").primaryKey(),
    /** Bytes per second each download may use; `null` for no limit. */
    downloadSpeedLimit: integer("download_speed_limit"),
  },
  (table) => [check("settings_single_row", sql`${table.id} = 1`)],
);

/** Accounts that sign in to the dashboard. Set from the command line only. */
export const admins = sqliteTable("admins", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  /** Argon2id, in the PHC string format `Bun.password` writes. */
  passwordHash: text("password_hash").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Dashboard sign-ins. Deleted on logout, password reset and admin removal. */
export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  adminId: integer("admin_id")
    .notNull()
    .references(() => admins.id, { onDelete: "cascade" }),
  /** SHA-256 of the token, hex. The token itself is never stored. */
  hash: text("hash").notNull().unique(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
});
