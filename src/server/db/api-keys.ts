import { and, asc, eq, isNull } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { DateTime, Effect } from "effect";

import { type ApiKeyInfo, ApiKeyExists, Unauthorized } from "../../domain/ApiKey.ts";
import { generateSecret, hashSecret, SECRET_PREFIX } from "../auth/secret.ts";
import type { ApiKeys } from "../ports/ApiKeys.ts";
import { apiKeys } from "./schema.ts";

/** A stored key without its id and hash. */
const toInfo = ({ id: _id, hash: _hash, ...info }: typeof apiKeys.$inferSelect): ApiKeyInfo => info;

/** The current time, ISO 8601. */
const now = Effect.map(DateTime.now, DateTime.formatIso);

/** {@link ApiKeys} on SQLite. */
export const makeApiKeys = (db: BunSQLiteDatabase): ApiKeys["Service"] => ({
  authenticate: (secret) =>
    Effect.suspend(() => {
      const row = secret.startsWith(SECRET_PREFIX)
        ? db
            .select()
            .from(apiKeys)
            .where(and(eq(apiKeys.hash, hashSecret(secret)), isNull(apiKeys.revokedAt)))
            .all()[0]
        : undefined;
      return row ? Effect.succeed(toInfo(row)) : Effect.fail(new Unauthorized());
    }),

  create: Effect.fnUntraced(function* (name, scopes) {
    const createdAt = yield* now;
    const secret = generateSecret();
    // No row comes back when an active key already has this name.
    const row = db
      .insert(apiKeys)
      .values({ name, hash: hashSecret(secret), scopes: [...new Set(scopes)], createdAt })
      .onConflictDoNothing()
      .returning()
      .all()[0];
    if (!row) return yield* new ApiKeyExists({ keyName: name });
    return { secret, info: toInfo(row) };
  }),

  list: Effect.sync(() =>
    db.select().from(apiKeys).orderBy(asc(apiKeys.createdAt), asc(apiKeys.id)).all().map(toInfo),
  ),

  revoke: (name) =>
    Effect.map(now, (revokedAt) => {
      const revoked = db
        .update(apiKeys)
        .set({ revokedAt })
        .where(and(eq(apiKeys.name, name), isNull(apiKeys.revokedAt)))
        .returning()
        .all();
      return revoked.length > 0;
    }),
});
