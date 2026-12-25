/**
 * The settings Commands. Saving is shared by the Speed & queue page and the speed
 * card's Limit menu, so it returns the settings and keeps its typed error:
 * each caller maps it to its own messages with `Command.match`.
 */
import { Effect } from "effect";
import { Command } from "effect/ui";

import { ApiError } from "../../domain/ApiError.ts";
import { AppliedSettings, ServerSettings, SettingsChange } from "../../domain/Settings.ts";
import { GetSettings } from "./queries/GetSettings.ts";
import { SettingsApi } from "./services/SettingsApi.ts";

/**
 * Saves the settings given; the others stay. Every view of them refetches after
 * it. {@link SettingsApi} sends them one after the other, so the last choice made is the one that
 * stays. No `mode: "queue"` here: that would drop the waiting ones when the page is left.
 */
export class SaveSettings extends Command.Service<SaveSettings>()("settings/SaveSettings", {
  args: { settings: SettingsChange },
  success: ServerSettings,
  error: ApiError,
  invalidates: () => [GetSettings],
}) {
  /** Runs through {@link SettingsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SettingsApi;
      return ({ settings }) => api.save(settings);
    }),
  );
}

/** Restarts the running downloads, so they take the speed limit now. */
export class ApplySettings extends Command.Service<ApplySettings>()("settings/ApplySettings", {
  success: AppliedSettings,
  error: ApiError,
}) {
  /** Runs through {@link SettingsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SettingsApi;
      return () => api.apply;
    }),
  );
}
