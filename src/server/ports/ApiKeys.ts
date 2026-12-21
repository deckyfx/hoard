import { Context, type Effect, type Option } from "effect";

import type { ApiKeyExists, ApiKeyInfo, CreatedApiKey, Unauthorized } from "../../domain/ApiKey.ts";

/** API key management. Secrets start with `hk_`. */
export class ApiKeys extends Context.Service<
  ApiKeys,
  {
    /**
     * Resolves a secret to its key, unless unknown or revoked. A success
     * records the use, at most once a minute.
     */
    authenticate(secret: string): Effect.Effect<ApiKeyInfo, Unauthorized>;
    create(name: string): Effect.Effect<CreatedApiKey, ApiKeyExists>;
    /** Oldest first, revoked keys included. */
    readonly list: Effect.Effect<ReadonlyArray<ApiKeyInfo>>;
    /**
     * Revokes the active key with this name, in one write: a key is active or
     * revoked, never in between. Jobs are not touched. `None` when no active
     * key has this name.
     */
    revoke(name: string): Effect.Effect<Option.Option<ApiKeyInfo>>;
  }
>()("hoard/ApiKeys") {}
