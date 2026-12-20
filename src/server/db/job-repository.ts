import { asc, eq, getTableColumns, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect, Option } from "effect";

import { JobNotFound } from "../../domain/Job.ts";
import type { JobPatch, JobRecord, JobRepository } from "../ports/JobRepository.ts";
import { jobs } from "./schema.ts";

/** A stored row without its ordering column. */
const toRecord = ({ seq: _seq, ...record }: typeof jobs.$inferSelect): JobRecord => record;

/** Every column a listing needs; the cookie blob is only tested for. */
const { cookies: _cookies, seq: _seq, ...listColumns } = getTableColumns(jobs);
const listed = {
  ...listColumns,
  hasCookies: sql<boolean>`${jobs.cookies} is not null`.mapWith(Boolean),
};

/**
 * The columns a patch sets; `undefined` leaves one unchanged. The type makes a
 * new `JobRecord` field a compile error here, and keeps `id` and `createdAt`
 * out even when a whole record is passed as a patch.
 */
const toChanges = (
  patch: JobPatch,
): { [K in keyof Required<JobPatch>]: JobRecord[K] | undefined } => ({
  url: patch.url,
  fileName: patch.fileName,
  state: patch.state,
  tags: patch.tags,
  sizeBytes: patch.sizeBytes,
  doneBytes: patch.doneBytes,
  speedBps: patch.speedBps,
  error: patch.error,
  referer: patch.referer,
  userAgent: patch.userAgent,
  cookies: patch.cookies,
});

/** {@link JobRepository} on SQLite. */
export const makeJobRepository = (db: BunSQLiteDatabase): JobRepository["Service"] => {
  const select = (id: string) => db.select().from(jobs).where(eq(jobs.id, id)).all()[0];

  return {
    insert: (record) =>
      Effect.sync(() => {
        db.insert(jobs).values(record).run();
      }),

    find: (id) => Effect.sync(() => Option.map(Option.fromNullishOr(select(id)), toRecord)),

    list: Effect.sync(() =>
      db.select(listed).from(jobs).orderBy(asc(jobs.createdAt), asc(jobs.seq)).all(),
    ),

    update: (id, patch) =>
      Effect.suspend(() => {
        const changes = toChanges(patch);
        // Drizzle rejects an update that sets nothing.
        const row = Object.values(changes).some((value) => value !== undefined)
          ? db.update(jobs).set(changes).where(eq(jobs.id, id)).returning().all()[0]
          : select(id);
        // The write-ahead log still holds the old cookies until it is emptied.
        if (row && changes.cookies === null) db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
        return row ? Effect.succeed(toRecord(row)) : Effect.fail(new JobNotFound({ id }));
      }),
  };
};
