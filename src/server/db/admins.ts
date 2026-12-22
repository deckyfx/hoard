import { asc, count, eq, lte } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { DateTime, Effect, Option } from "effect";

import { Unauthorized } from "../../domain/ApiKey.ts";
import {
  AdminNotFound,
  InvalidPassword,
  LastAdmin,
  LoginFailed,
  passwordProblem,
  SESSION_LIFETIME_MS,
  SetupDone,
} from "../../domain/Auth.ts";
import {
  generateSecret,
  hashPassword,
  hashSecret,
  SESSION_PREFIX,
  verifyPassword,
} from "../auth/secret.ts";
import type { Admins } from "../ports/Admins.ts";
import { bestEffort } from "./best-effort.ts";
import { admins, sessions } from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A session is renewed on use once less than this much of it is left, so at most once a day. */
const RENEW_BELOW_MS = SESSION_LIFETIME_MS - DAY_MS;

/** The current time in milliseconds, from Effect's clock. */
const nowMillis = Effect.map(DateTime.now, DateTime.toEpochMillis);

/** ISO 8601, as every timestamp is stored. */
const iso = (millis: number): string => new Date(millis).toISOString();

/** {@link Admins} on SQLite. */
export const makeAdmins = (db: BunSQLiteDatabase): Admins["Service"] => {
  /** A session by token hash, with its admin's name; a removed admin's sessions match nothing. */
  const findSession = (hash: string) =>
    db
      .select({
        sessionId: sessions.id,
        username: admins.username,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .innerJoin(admins, eq(sessions.adminId, admins.id))
      .where(eq(sessions.hash, hash))
      .get();

  return {
    configured: Effect.sync(() => (db.select({ n: count() }).from(admins).get()?.n ?? 0) > 0),

    list: Effect.sync(() =>
      db
        .select({
          username: admins.username,
          createdAt: admins.createdAt,
          updatedAt: admins.updatedAt,
        })
        .from(admins)
        .orderBy(asc(admins.createdAt), asc(admins.id))
        .all(),
    ),

    set: Effect.fnUntraced(function* (username, password) {
      const problem = passwordProblem(password);
      if (problem !== null) return yield* new InvalidPassword({ reason: problem });
      const passwordHash = yield* Effect.promise(() => hashPassword(password));
      const at = iso(yield* nowMillis);
      return db.transaction(
        (tx) => {
          const existing = tx.select().from(admins).where(eq(admins.username, username)).get();
          if (!existing) {
            tx.insert(admins)
              .values({ username, passwordHash, createdAt: at, updatedAt: at })
              .run();
            return "created" as const;
          }
          tx.update(admins)
            .set({ passwordHash, updatedAt: at })
            .where(eq(admins.id, existing.id))
            .run();
          // A reset is also the way back in after a leaked password.
          tx.delete(sessions).where(eq(sessions.adminId, existing.id)).run();
          return "reset" as const;
        },
        { behavior: "immediate" },
      );
    }),

    insertFirstAdmin: Effect.fnUntraced(function* (username, password) {
      const problem = passwordProblem(password);
      if (problem !== null) return yield* new InvalidPassword({ reason: problem });
      const passwordHash = yield* Effect.promise(() => hashPassword(password));
      const now = yield* nowMillis;
      const token = generateSecret(SESSION_PREFIX);
      const expiresAt = iso(now + SESSION_LIFETIME_MS);
      const made = db.transaction(
        (tx) => {
          // Inside the transaction, so a second setup that raced this one finds the table full.
          if ((tx.select({ n: count() }).from(admins).get()?.n ?? 0) > 0) return undefined;
          const admin = tx
            .insert(admins)
            .values({ username, passwordHash, createdAt: iso(now), updatedAt: iso(now) })
            .returning({ id: admins.id })
            .get();
          const session = tx
            .insert(sessions)
            .values({
              adminId: admin.id,
              hash: hashSecret(token),
              createdAt: iso(now),
              expiresAt,
            })
            .returning({ sessionId: sessions.id })
            .get();
          return session.sessionId;
        },
        { behavior: "immediate" },
      );
      if (made === undefined) return yield* new SetupDone();
      return { token, sessionId: made, username, expiresAt };
    }),

    remove: Effect.fnUntraced(function* (username) {
      const outcome = db.transaction(
        (tx) => {
          const existing = tx.select().from(admins).where(eq(admins.username, username)).get();
          if (!existing) return "missing" as const;
          if ((tx.select({ n: count() }).from(admins).get()?.n ?? 0) <= 1) return "last" as const;
          tx.delete(sessions).where(eq(sessions.adminId, existing.id)).run();
          tx.delete(admins).where(eq(admins.id, existing.id)).run();
          return "removed" as const;
        },
        { behavior: "immediate" },
      );
      if (outcome === "missing") return yield* new AdminNotFound({ username });
      if (outcome === "last") return yield* new LastAdmin({ username });
    }),

    login: Effect.fnUntraced(function* (username, password) {
      const account = db.select().from(admins).where(eq(admins.username, username)).get();
      const matches = yield* Effect.promise(() =>
        verifyPassword(password, account?.passwordHash ?? null),
      );
      if (!account || !matches) return yield* new LoginFailed();

      const now = yield* nowMillis;
      const token = generateSecret(SESSION_PREFIX);
      const expiresAt = iso(now + SESSION_LIFETIME_MS);
      const started = db.transaction(
        (tx) => {
          // A reset or removal that landed during the password check wins.
          const current = tx.select().from(admins).where(eq(admins.id, account.id)).get();
          if (current?.passwordHash !== account.passwordHash) return undefined;
          tx.delete(sessions)
            .where(lte(sessions.expiresAt, iso(now)))
            .run();
          return tx
            .insert(sessions)
            .values({
              adminId: account.id,
              hash: hashSecret(token),
              createdAt: iso(now),
              expiresAt,
            })
            .returning({ sessionId: sessions.id })
            .get();
        },
        { behavior: "immediate" },
      );
      if (!started) return yield* new LoginFailed();
      return { token, sessionId: started.sessionId, username: account.username, expiresAt };
    }),

    authenticate: Effect.fnUntraced(function* (token) {
      const session = token.startsWith(SESSION_PREFIX) ? findSession(hashSecret(token)) : undefined;
      if (!session) return yield* new Unauthorized({ reason: "session" });

      const now = yield* nowMillis;
      const left = Date.parse(session.expiresAt) - now;
      if (!(left > 0)) {
        db.delete(sessions).where(eq(sessions.id, session.sessionId)).run();
        return yield* new Unauthorized({ reason: "session" });
      }
      if (left > RENEW_BELOW_MS) return { ...session, renewed: false };
      const expiresAt = iso(now + SESSION_LIFETIME_MS);
      // A session read as valid stays valid when its renewal cannot be written: it keeps
      // its remaining lifetime and is renewed on a later request.
      const renewed = yield* bestEffort("renew an admin session", () => {
        db.update(sessions).set({ expiresAt }).where(eq(sessions.id, session.sessionId)).run();
      });
      return renewed ? { ...session, expiresAt, renewed: true } : { ...session, renewed: false };
    }),

    check: Effect.fnUntraced(function* (token) {
      const session = token.startsWith(SESSION_PREFIX) ? findSession(hashSecret(token)) : undefined;
      if (!session || !(Date.parse(session.expiresAt) > (yield* nowMillis))) {
        return yield* new Unauthorized({ reason: "session" });
      }
      return session;
    }),

    logout: (token) =>
      Effect.sync(() => {
        if (!token.startsWith(SESSION_PREFIX)) return Option.none();
        const hash = hashSecret(token);
        const session = findSession(hash);
        db.delete(sessions).where(eq(sessions.hash, hash)).run();
        return Option.fromUndefinedOr(session);
      }),
  };
};
