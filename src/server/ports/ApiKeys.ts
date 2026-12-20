import { Context, type Effect } from "effect";

import type { ApiKeyExists, ApiKeyInfo, Scope, Unauthorized } from "../../domain/ApiKey.ts";

/** A new key. `secret` exists only here; the server stores its hash. */
export interface CreatedApiKey {
  readonly secret: string;
  readonly info: ApiKeyInfo;
}

/** API key management. Secrets start with `hk_`. */
export class ApiKeys extends Context.Service<
  ApiKeys,
  {
    /** Resolves a secret to its key, unless unknown or revoked. */
    authenticate(secret: string): Effect.Effect<ApiKeyInfo, Unauthorized>;
    create(name: string, scopes: ReadonlyArray<Scope>): Effect.Effect<CreatedApiKey, ApiKeyExists>;
    readonly list: Effect.Effect<ReadonlyArray<ApiKeyInfo>>;
    /** Returns `false` when no active key has this name. */
    revoke(name: string): Effect.Effect<boolean>;
  }
>()("hoard/ApiKeys") {}
