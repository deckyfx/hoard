import { sql } from "drizzle-orm";
import { check, customType, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Types only: drizzle-kit loads this file on its own.
import type { CaptureRules } from "../../domain/Capture.ts";
import type { CategoryIcon } from "../../domain/Category.ts";
import type { JobEngine, JobState, LogLevel, Media } from "../../domain/Job.ts";
import type { EjsEngine } from "../../domain/Tools.ts";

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
  /** `auto` until such a job starts and is looked up. */
  engine: text("engine").$type<JobEngine>().notNull().default("aria2"),
  /** What a `ytdlp` job takes, as JSON; `null` for `aria2` and an unsettled `auto`. */
  media: text("media", { mode: "json" }).$type<Media>(),
  /** A category's id. Without a foreign key: deleting one moves its jobs to `other` first. */
  category: text("category").notNull().default("other"),
  /** A person chose the category, so finding out the file's name does not change it. */
  categoryChosen: integer("category_chosen", { mode: "boolean" }).notNull().default(false),
  /** The folder inside the download folder a finished file is in; empty for that folder itself. */
  folder: text("folder").notNull().default(""),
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
  /** Where the job stands in the queue: the lowest starts first. Kept once it has started. */
  queuePosition: integer("queue_position").notNull().default(0),
});

/** What happened to each job, for a person to read; deleted with it. */
export const jobLog = sqliteTable(
  "job_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    at: text("at").notNull(),
    level: text("level").$type<LogLevel>().notNull(),
    text: text("text").notNull(),
  },
  (table) => [index("job_log_job").on(table.jobId, table.id)],
);

/** What downloads are sorted into. Property names match `Category`. */
export const categories = sqliteTable("categories", {
  /** Order made; the built-in ones come with the migration, first. */
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  id: text("id").notNull().unique(),
  name: text("name").notNull(),
  icon: text("icon").$type<CategoryIcon>().notNull(),
  extensions: text("extensions", { mode: "json" }).$type<ReadonlyArray<string>>().notNull(),
  folder: text("folder").notNull(),
  builtIn: integer("built_in", { mode: "boolean" }).notNull().default(false),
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
    /** How many downloads run at once. Checked against `SIMULTANEOUS` as it is read. */
    simultaneousDownloads: integer("simultaneous_downloads").notNull().default(3),
    /** Finished files go to their category's folder. */
    sortIntoFolders: integer("sort_into_folders", { mode: "boolean" }).notNull().default(true),
    /**
     * The runtime yt-dlp runs YouTube's challenge code in: `quickjs` or `deno`.
     * Checked against `EjsEngine` as it is read.
     */
    ejsEngine: text("ejs_engine").$type<EjsEngine>().notNull().default("quickjs"),
    /** What extensions take over, checked as it is read; `null` for the defaults. */
    captureRules: text("capture_rules", { mode: "json" }).$type<CaptureRules>(),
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
