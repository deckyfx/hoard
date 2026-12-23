import { Schema } from "effect";

/** Letters, digits, `.`, `_` and `-`, so a name is safe to print and type. */
export const NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$";

/**
 * A key as it can be listed: never the secret or its hash. Every active key may
 * use the jobs API and `GET /api/me`; managing keys needs the admin sign-in.
 */
export const ApiKeyInfo = Schema.Struct({
  /** Never reused, also after a delete; jobs record it as `createdByKeyId`. */
  id: Schema.Finite,
  name: Schema.String,
  /** ISO 8601. */
  createdAt: Schema.String,
  /**
   * Always `null`: a key is deleted, not kept as revoked. Still sent so the
   * dashboard of this release keeps working; it goes when the dashboard moves to
   * Delete. A job whose `createdByKeyId` is not in the key list names a deleted key.
   */
  revokedAt: Schema.NullOr(Schema.String),
  /** ISO 8601, updated at most once a minute; `null` if never used. */
  lastUsedAt: Schema.NullOr(Schema.String),
});

/** Decoded form of {@link ApiKeyInfo}. */
export type ApiKeyInfo = typeof ApiKeyInfo.Type;

/** A new key: the secret is in this answer only, the server keeps its hash. */
export const CreatedApiKey = Schema.Struct({
  secret: Schema.String,
  key: ApiKeyInfo,
});

/** Decoded form of {@link CreatedApiKey}. */
export type CreatedApiKey = typeof CreatedApiKey.Type;

/**
 * Why a request has no caller.
 * - `missing`: no key and no sign-in
 * - `key`: an unknown or revoked key
 * - `session`: an unknown or expired sign-in
 * - `admin-only`: a key, on a route that needs the admin sign-in
 */
export const UnauthorizedReason = Schema.Literals(["missing", "key", "session", "admin-only"]);

/** Decoded form of {@link UnauthorizedReason}. */
export type UnauthorizedReason = typeof UnauthorizedReason.Type;

/** The request has no valid caller for what it asks. */
export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  reason: UnauthorizedReason,
}) {}

/** A key with this name already exists. */
export class ApiKeyExists extends Schema.TaggedError<ApiKeyExists>()("ApiKeyExists", {
  keyName: Schema.String,
}) {}

/** No key has this name. */
export class ApiKeyNotFound extends Schema.TaggedError<ApiKeyNotFound>()("ApiKeyNotFound", {
  keyName: Schema.String,
}) {}

/** The caller already holds as many progress streams as it may. */
export class TooManyStreams extends Schema.TaggedError<TooManyStreams>()("TooManyStreams", {
  limit: Schema.Finite,
}) {}
