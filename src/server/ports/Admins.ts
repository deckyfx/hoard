import { Context, type Effect, type Option } from "effect";

import type { Unauthorized } from "../../domain/ApiKey.ts";
import type {
  AdminInfo,
  AdminNotFound,
  InvalidPassword,
  LastAdmin,
  LoginFailed,
  SetupDone,
} from "../../domain/Auth.ts";

/** A valid dashboard session. */
export interface AdminSession {
  readonly sessionId: number;
  readonly username: string;
  /** ISO 8601. */
  readonly expiresAt: string;
}

/** A session that a check found valid. */
export interface CheckedSession extends AdminSession {
  /** The check moved `expiresAt` on, so the cookie should be sent again. */
  readonly renewed: boolean;
}

/** A new session. `token` exists only here; the server stores its hash. */
export interface StartedSession extends AdminSession {
  readonly token: string;
}

/**
 * Admin accounts and their sessions. The first account is made by the setup page; later ones
 * from the command line only. Job code never depends on this: a job outlives every session.
 */
export class Admins extends Context.Service<
  Admins,
  {
    /** Whether any admin exists. */
    readonly configured: Effect.Effect<boolean>;
    readonly list: Effect.Effect<ReadonlyArray<AdminInfo>>;
    /**
     * Creates the admin, or sets a new password and ends all of its sessions
     * in the same transaction.
     */
    set(username: string, password: string): Effect.Effect<"created" | "reset", InvalidPassword>;
    /**
     * Makes the FIRST admin and its session in one transaction that inserts
     * only while no admin exists, so of two racing calls one gets `SetupDone`.
     * Nothing checks the username or who asks: the route does.
     */
    insertFirstAdmin(
      username: string,
      password: string,
    ): Effect.Effect<StartedSession, InvalidPassword | SetupDone>;
    /** Deletes the admin and its sessions; refuses to remove the last one. */
    remove(username: string): Effect.Effect<void, AdminNotFound | LastAdmin>;
    /**
     * Checks the password and starts a session. An unknown username takes as
     * long as a wrong password: it is checked against a dummy hash.
     */
    login(username: string, password: string): Effect.Effect<StartedSession, LoginFailed>;
    /**
     * Resolves a session token, unless unknown or expired. Moves the expiry
     * on at most once a day.
     */
    authenticate(token: string): Effect.Effect<CheckedSession, Unauthorized>;
    /**
     * Resolves a session token like {@link authenticate}, but only reads: the
     * expiry is never moved on and nothing is deleted. For checks whose result
     * never reaches the browser's cookie, such as an open stream's recheck.
     */
    check(token: string): Effect.Effect<AdminSession, Unauthorized>;
    /** Ends the session of this token; `None` when there was none. */
    logout(token: string): Effect.Effect<Option.Option<AdminSession>>;
  }
>()("hoard/Admins") {}
