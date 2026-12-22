import { and, asc, eq, isNull } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { DateTime, Effect, Option } from "effect";

import { type ApiKeyInfo, ApiKeyExists, Unauthorized } from "../../domain/ApiKey.ts";
import { generateSecret, hashSecret, SECRET_PREFIX } from "../auth/secret.ts";
import type { ApiKeys } from "../ports/ApiKeys.ts";
import { bestEffort } from "./best-effort.ts";
import { apiKeys } from "./schema.ts";

/** How often a key's `last_used_at` is written at most. */
const TOUCH_EVERY_MS = 60_000;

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
      // Display only: a failed write must not fail a key that was verified by reading.
      const touched = yield* bestEffort("record the use of an API key", () => {
        db.update(apiKeys)
          .set({ lastUsedAt: usedAt })
          .where(and(eq(apiKeys.id, row.id), isNull(apiKeys.revokedAt)))
          .run();
      });
      return toInfo(touched ? { ...row, lastUsedAt: usedAt } : row);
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
