import { and, asc, eq, isNull } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { DateTime, Effect, Option, Schema } from "effect";

import { type ApiKeyInfo, ApiKeyExists, Unauthorized } from "../../domain/ApiKey.ts";
import { generateSecret, hashSecret, SECRET_PREFIX } from "../auth/secret.ts";
import type { ApiKeys } from "../ports/ApiKeys.ts";
import { apiKeys } from "./schema.ts";

/** How often a key's `last_used_at` is written at most. */
const TOUCH_EVERY_MS = 60_000;

/** When a failed `last_used_at` write was last reported, so a database that stays busy logs once a minute. */
let lastReport = Number.NEGATIVE_INFINITY;

/** The use of a key could not be recorded. `kind` is the error's class and code only: what it quotes may hold the key. */
class TouchFailed extends Schema.TaggedError<TouchFailed>()("TouchFailed", {
  kind: Schema.String,
}) {}

/** The class and code of a storage error, such as `Error SQLITE_BUSY`. */
const kindOf = (error: unknown): string =>
  error instanceof Error
    ? "code" in error && typeof error.code === "string"
      ? `${error.name} ${error.code}`
      : error.name
    : "not an Error";

/** Says so, at most once a minute, and never with what the error quotes. */
const reportTouchFailure = ({ kind }: TouchFailed, at: number): void => {
  if (at - lastReport < TOUCH_EVERY_MS) return;
  lastReport = at;
  console.error(`Could not record the use of an API key (${kind}); the key still works`);
};

/** A stored key without its hash. */
const toInfo = ({ hash: _hash, ...info }: typeof apiKeys.$inferSelect): ApiKeyInfo => info;

/** The current time, ISO 8601. */
const now = Effect.map(DateTime.now, DateTime.formatIso);

/** {@link ApiKeys} on SQLite. */
export const makeApiKeys = (db: BunSQLiteDatabase): ApiKeys["Service"] => ({
  authenticate: Effect.fnUntraced(function* (secret) {
    const row = secret.startsWith(SECRET_PREFIX)
      ? db
          .select()
          .from(apiKeys)
          .where(and(eq(apiKeys.hash, hashSecret(secret)), isNull(apiKeys.revokedAt)))
          .all()[0]
      : undefined;
    if (!row) return yield* new Unauthorized({ reason: "key" });

    // Only after the check passed, and rarely: it is for display.
    const usedAt = yield* now;
    const last = row.lastUsedAt === null ? Number.NaN : Date.parse(row.lastUsedAt);
    if (!(Date.parse(usedAt) - last < TOUCH_EVERY_MS)) {
      // Display only: when the write fails (a busy or full database) the key still works,
      // as it did before this column existed.
      return yield* Effect.try({
        try: () => {
          db.update(apiKeys)
            .set({ lastUsedAt: usedAt })
            .where(and(eq(apiKeys.id, row.id), isNull(apiKeys.revokedAt)))
            .run();
        },
        catch: (error) => new TouchFailed({ kind: kindOf(error) }),
      }).pipe(
        Effect.match({
          onSuccess: () => toInfo({ ...row, lastUsedAt: usedAt }),
          onFailure: (error) => {
            reportTouchFailure(error, Date.parse(usedAt));
            return toInfo(row);
          },
        }),
      );
    }
    return toInfo(row);
  }),

  create: Effect.fnUntraced(function* (name) {
    const createdAt = yield* now;
    const secret = generateSecret();
    // No row comes back when an active key already has this name.
    const row = db
      .insert(apiKeys)
      .values({ name, hash: hashSecret(secret), createdAt })
      .onConflictDoNothing()
      .returning()
      .all()[0];
    if (!row) return yield* new ApiKeyExists({ keyName: name });
    return { secret, key: toInfo(row) };
  }),

  list: Effect.sync(() =>
    db.select().from(apiKeys).orderBy(asc(apiKeys.createdAt), asc(apiKeys.id)).all().map(toInfo),
  ),

  revoke: (name) =>
    Effect.map(now, (revokedAt) => {
      const [revoked] = db
        .update(apiKeys)
        .set({ revokedAt })
        .where(and(eq(apiKeys.name, name), isNull(apiKeys.revokedAt)))
        .returning()
        .all();
      return Option.map(Option.fromUndefinedOr(revoked), toInfo);
    }),
});
