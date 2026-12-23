import { Context, type Effect, type Option } from "effect";

import type { ApiKeyExists, ApiKeyInfo, CreatedApiKey, Unauthorized } from "../../domain/ApiKey.ts";

/** API key management. Secrets start with `hk_`. */
export class ApiKeys extends Context.Service<
  ApiKeys,
  {
    /**
     * Resolves a secret to its key, unless unknown or deleted. A success
     * records the use, at most once a minute.
     */
    authenticate(secret: string): Effect.Effect<ApiKeyInfo, Unauthorized>;
    create(name: string): Effect.Effect<CreatedApiKey, ApiKeyExists>;
    /** Oldest first. A deleted key is not listed. */
    readonly list: Effect.Effect<ReadonlyArray<ApiKeyInfo>>;
    /**
     * Deletes the key with this name, in one write: it works until then and never
     * after. Jobs are not touched: they keep its name and id as a label. Returns
     * the deleted key, `None` when no key has this name.
     */
    remove(name: string): Effect.Effect<Option.Option<ApiKeyInfo>>;
  }
>()("hoard/ApiKeys") {}
