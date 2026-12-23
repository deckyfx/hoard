import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { ServerSettings } from "../../../domain/Settings.ts";
import { SettingsApi } from "../services/SettingsApi.ts";

/**
 * The server's settings. The Speed limit page edits them; the speed card's Limit
 * menu and the downloads page's status bar show the speed limit.
 */
export class GetSettings extends Query.Service<GetSettings>()("settings/GetSettings", {
  args: {},
  success: ServerSettings,
  error: ApiError,
  staleTime: "30 seconds",
}) {
  /** Runs the query through {@link SettingsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SettingsApi;
      return () => api.get;
    }),
  );
}
