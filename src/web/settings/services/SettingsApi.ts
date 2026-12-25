import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { AppliedSettings, ServerSettings, SettingsChange } from "../../../domain/Settings.ts";
import { type Explain, request } from "../../shared/request.ts";
import { makeTurns } from "../../shared/turns.ts";

/** What a refused save means. */
const explainSave: Explain = ({ status }) =>
  status === 422
    ? "The server did not accept that. A speed is 1 KiB/s to 10240 MiB/s, and 1 to 9 downloads run at once."
    : null;

/** The server's settings routes, for the signed-in admin. */
export class SettingsApi extends Context.Service<
  SettingsApi,
  {
    readonly get: Effect.Effect<ServerSettings, ApiError>;
    /**
     * Changes the settings given and answers all; downloads take a speed limit as they start or
     * resume. Saves go one after the other, from any page, and one made is sent even if its page is left.
     */
    save(change: SettingsChange): Effect.Effect<ServerSettings, ApiError>;
    /** Restarts the running downloads so they take the settings now, once the saves made are done. */
    readonly apply: Effect.Effect<AppliedSettings, ApiError>;
  }
>()("hoard/web/SettingsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    SettingsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const inTurn = yield* makeTurns;
      return {
        get: request(() => client.api.settings.get()),
        save: (change) =>
          inTurn(request(() => client.api.settings.patch({ ...change }), explainSave)),
        // After any save still on its way, so the downloads don't start again on the old limit.
        apply: inTurn(request(() => client.api.settings.apply.post())),
      };
    }),
  );
}
