import { Schema } from "effect";

import { NAME_PATTERN } from "./ApiKey.ts";

/** Who made a request: `GET /api/me`. */
export const Caller = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("key"), name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("admin"), username: Schema.String }),
]);

/** Decoded form of {@link Caller}. */
export type Caller = typeof Caller.Type;

/** What the dashboard needs before anyone signs in: `GET /api/auth`. */
export const AuthStatus = Schema.Struct({ adminConfigured: Schema.Boolean });

/** Decoded form of {@link AuthStatus}. */
export type AuthStatus = typeof AuthStatus.Type;

/** A signed-in admin: the answer to `POST /api/login`. */
export const SignedIn = Schema.Struct({ username: Schema.String });

/** Decoded form of {@link SignedIn}. */
export type SignedIn = typeof SignedIn.Type;

/** An admin account as it can be listed: never the password hash. */
export interface AdminInfo {
  readonly username: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** ISO 8601: the last password change. */
  readonly updatedAt: string;
}

/** How long a dashboard session lasts after its last renewal: 30 days. */
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Password length rules. */
export const PASSWORD = {
  /** Characters, counted as code points. */
  minLength: 8,
  /** UTF-8 bytes; longer input is refused before it is hashed. */
  maxBytes: 1024,
} as const;

/** Why `password` cannot be used, or `null` when it can. */
export const passwordProblem = (password: string): string | null => {
  if ([...password].length < PASSWORD.minLength) {
    return `The password needs at least ${PASSWORD.minLength} characters`;
  }
  if (new TextEncoder().encode(password).length > PASSWORD.maxBytes) {
    return `The password may be at most ${PASSWORD.maxBytes} bytes`;
  }
  return null;
};

/** The username's rules: the ones of key names. */
const USERNAME = new RegExp(NAME_PATTERN);

/** Why `username` cannot be used, or `null` when it can. */
export const usernameProblem = (username: string): string | null =>
  USERNAME.test(username)
    ? null
    : "The username may use letters, digits, dots, dashes and underscores, starts with a letter or digit, and has at most 64 characters";

/** Wrong username or password; which one is never said. */
export class LoginFailed extends Schema.TaggedError<LoginFailed>()("LoginFailed", {}) {}

/** Too many failed logins in a row: wait before trying again. */
export class LoginThrottled extends Schema.TaggedError<LoginThrottled>()("LoginThrottled", {
  retryAfterSeconds: Schema.Finite,
}) {}

/** Enough passwords are being checked already; try again shortly. */
export class LoginBusy extends Schema.TaggedError<LoginBusy>()("LoginBusy", {}) {}

/**
 * A request signed in by the session cookie that changes something came
 * without an `Origin` of this server.
 */
export class CrossOrigin extends Schema.TaggedError<CrossOrigin>()("CrossOrigin", {}) {}

/** No admin has this username. */
export class AdminNotFound extends Schema.TaggedError<AdminNotFound>()("AdminNotFound", {
  username: Schema.String,
}) {}

/** Removing this admin would leave none, and nobody could sign in. */
export class LastAdmin extends Schema.TaggedError<LastAdmin>()("LastAdmin", {
  username: Schema.String,
}) {}

/** The password breaks a rule of {@link PASSWORD}. */
export class InvalidPassword extends Schema.TaggedError<InvalidPassword>()("InvalidPassword", {
  reason: Schema.String,
}) {}

/** The username breaks a rule of {@link usernameProblem}. */
export class InvalidUsername extends Schema.TaggedError<InvalidUsername>()("InvalidUsername", {
  reason: Schema.String,
}) {}

/** The first admin exists already, so setup is finished. */
export class SetupDone extends Schema.TaggedError<SetupDone>()("SetupDone", {}) {}

/** The setup key sent is not the one this server issued. */
export class SetupKeyWrong extends Schema.TaggedError<SetupKeyWrong>()("SetupKeyWrong", {}) {}
