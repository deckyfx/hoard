import { and, asc, desc, eq, getTableColumns, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect, Option } from "effect";

import { JobNotFound, LIMITS } from "../../domain/Job.ts";
import type { JobPatch, JobRecord, JobRepository } from "../ports/JobRepository.ts";
import { bestEffort } from "./best-effort.ts";
import { jobLog, jobs } from "./schema.ts";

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
 * new `JobRecord` field a compile error here, and keeps `id`, `createdAt` and
 * the creator out even when a whole record is passed as a patch.
 */
const toChanges = (
  patch: JobPatch,
): { [K in keyof Required<JobPatch>]: JobRecord[K] | undefined } => ({
  url: patch.url,
  engine: patch.engine,
  media: patch.media,
  fileName: patch.fileName,
  state: patch.state,
  category: patch.category,
  categoryChosen: patch.categoryChosen,
  folder: patch.folder,
  sizeBytes: patch.sizeBytes,
  doneBytes: patch.doneBytes,
  speedBps: patch.speedBps,
  error: patch.error,
  referer: patch.referer,
  userAgent: patch.userAgent,
  cookies: patch.cookies,
  queuePosition: patch.queuePosition,
});

/** {@link JobRepository} on SQLite. */
export const makeJobRepository = (db: BunSQLiteDatabase): JobRepository["Service"] => {
  const select = (id: string) => db.select().from(jobs).where(eq(jobs.id, id)).all()[0];

  /**
   * Empties the write-ahead log, which still holds cookies just deleted. A
   * process reading the database blocks that; SQLite reports it without throwing.
   * It runs after the change is committed, so it is best effort: a checkpoint
   * that throws is logged by kind and never fails the change, which callers
   * must go on to report, as a removal tells its watchers.
   */
  const emptyLog = Effect.gen(function* () {
    let busy = false;
    yield* bestEffort("empty the write-ahead log, which may still hold deleted cookies", () => {
      const [result] = db.all<{ busy: number }>(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
      busy = Boolean(result?.busy);
    });
    if (busy) {
      yield* Effect.logWarning(
        "Deleted cookies may remain in the write-ahead log: another process is reading the database",
      );
    }
  });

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
        if (!row) return Effect.fail(new JobNotFound({ id }));
        const updated = Effect.succeed(toRecord(row));
        // The update is committed by now, so a busy log only warns.
        return changes.cookies === null ? Effect.andThen(emptyLog, updated) : updated;
      }),

    reorder: (places) =>
      Effect.sync(() =>
        db.transaction((tx) => {
          for (const { id, queuePosition } of places) {
            tx.update(jobs).set({ queuePosition }).where(eq(jobs.id, id)).run();
          }
        }),
      ),

    appendLog: (id, entry) =>
      Effect.sync(() =>
        db.transaction((tx) => {
          tx.insert(jobLog)
            .values({ ...entry, jobId: id })
            .run();
          // The newest entry past the ones kept, if there is one: it and all before it go.
          const [last] = tx
            .select({ id: jobLog.id })
            .from(jobLog)
            .where(eq(jobLog.jobId, id))
            .orderBy(desc(jobLog.id))
            .limit(1)
            .offset(LIMITS.logEntries)
            .all();
          if (last === undefined) return;
          tx.delete(jobLog)
            .where(and(eq(jobLog.jobId, id), lte(jobLog.id, last.id)))
            .run();
        }),
      ),

    log: (id) =>
      Effect.sync(() =>
        db
          .select({ id: jobLog.id, at: jobLog.at, level: jobLog.level, text: jobLog.text })
          .from(jobLog)
          .where(eq(jobLog.jobId, id))
          .orderBy(asc(jobLog.id))
          .all(),
      ),

    remove: (id) =>
      Effect.suspend(() => {
        const [row] = db.transaction((tx) => {
          // Not left to the foreign key: SQLite enforces none unless a connection asks for it.
          tx.delete(jobLog).where(eq(jobLog.jobId, id)).run();
          return tx.delete(jobs).where(eq(jobs.id, id)).returning({ cookies: jobs.cookies }).all();
        });
        if (!row) return Effect.succeed(false);
        // Committed by now; the row's cookies may still be in the log.
        return row.cookies === null ? Effect.succeed(true) : Effect.as(emptyLog, true);
      }),
  };
};
