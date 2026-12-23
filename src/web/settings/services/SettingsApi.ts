import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { AppliedSettings, ServerSettings } from "../../../domain/Settings.ts";
import { type Explain, request } from "../../shared/request.ts";

/** What a refused save means. */
const explainSave: Explain = ({ status }) =>
  status === 422 ? "The server did not accept that limit. Use 1 KiB/s to 10240 MiB/s." : null;

/** The server's settings routes, for the signed-in admin. */
export class SettingsApi extends Context.Service<
  SettingsApi,
  {
    readonly get: Effect.Effect<ServerSettings, ApiError>;
    /** Replaces the settings; downloads take them as they start or resume. */
    save(settings: ServerSettings): Effect.Effect<ServerSettings, ApiError>;
    /** Restarts the running downloads so they take the settings now. */
    readonly apply: Effect.Effect<AppliedSettings, ApiError>;
  }
>()("hoard/web/SettingsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    SettingsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        get: request(() => client.api.settings.get()),
        save: (settings) => request(() => client.api.settings.put({ ...settings }), explainSave),
        apply: request(() => client.api.settings.apply.post()),
      };
    }),
  );
}
