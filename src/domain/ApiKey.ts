import { Schema } from "effect";

/** What an API key may do. `admin` includes the others. */
export const Scope = Schema.Literals(["jobs:add", "jobs:read", "admin"]);

/** Decoded form of {@link Scope}. */
export type Scope = typeof Scope.Type;

/** A key as it can be listed: never the secret or its hash. */
export const ApiKeyInfo = Schema.Struct({
  name: Schema.String,
  scopes: Schema.Array(Scope),
  /** ISO 8601. */
  createdAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
});

/** Decoded form of {@link ApiKeyInfo}. */
export type ApiKeyInfo = typeof ApiKeyInfo.Type;

/** Whether a key may perform an action that needs `scope`. */
export const allows = (key: ApiKeyInfo, scope: Scope): boolean =>
  key.scopes.includes("admin") || key.scopes.includes(scope);

/** The request has no key, or an unknown or revoked one. */
export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

/** The key is valid but lacks the scope. */
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  scope: Scope,
}) {}

/** A key with this name already exists. */
export class ApiKeyExists extends Schema.TaggedError<ApiKeyExists>()("ApiKeyExists", {
  keyName: Schema.String,
}) {}

/** The key already holds as many progress streams as it may. */
export class TooManyStreams extends Schema.TaggedError<TooManyStreams>()("TooManyStreams", {
  limit: Schema.Finite,
}) {}
