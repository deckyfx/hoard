import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { ApiKeyInfo, CreatedApiKey } from "../../../domain/ApiKey.ts";
import { type Explain, request } from "../../shared/request.ts";

/** What a refused new key means. */
const explainCreate: Explain = ({ status }) => {
  if (status === 409) return "A key with that name exists already. Pick another name.";
  if (status === 422) {
    return "Use 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit.";
  }
  return null;
};

/** What a refused revoke means. */
const explainRevoke: Explain = ({ status }) =>
  status === 404 ? "That key is revoked already, or gone. The list shows it now." : null;

/** The server's key routes, for the signed-in admin. */
export class KeysApi extends Context.Service<
  KeysApi,
  {
    /** Oldest first, revoked keys included. */
    readonly list: Effect.Effect<ReadonlyArray<ApiKeyInfo>, ApiError>;
    /** The secret is in this answer only. */
    create(name: string): Effect.Effect<CreatedApiKey, ApiError>;
    revoke(name: string): Effect.Effect<ApiKeyInfo, ApiError>;
  }
>()("hoard/web/KeysApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    KeysApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.keys.get()),
        create: (name) => request(() => client.api.keys.post({ name }), explainCreate),
        revoke: (name) => request(() => client.api.keys({ name }).delete(), explainRevoke),
      };
    }),
  );
}
