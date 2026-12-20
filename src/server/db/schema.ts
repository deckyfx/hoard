import { sql } from "drizzle-orm";
import { customType, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Types only: drizzle-kit loads this file on its own.
import type { Scope } from "../../domain/ApiKey.ts";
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
});

/** API keys. A revoked key stays listed and frees its name. */
export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    /** SHA-256 of the secret, hex. The secret itself is never stored. */
    hash: text("hash").notNull().unique(),
    scopes: text("scopes", { mode: "json" }).$type<ReadonlyArray<Scope>>().notNull(),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("api_keys_active_name")
      .on(table.name)
      .where(sql`${table.revokedAt} is null`),
  ],
);
