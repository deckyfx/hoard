/** The options page's Commands: saving the settings and testing them against the server. */
import { Effect, Option, Schema } from "effect";
import { Command } from "effect/ui";

import type { Caller } from "../../domain/Auth.ts";
import { FeatureStore, HostAccess, RulesStore, SettingsStore } from "../shared/Browser.ts";
import { GetConnection, GetDashboard } from "../shared/connection.ts";
import { GetFeatures, GetRules } from "../shared/features.ts";
import { HoardClient, request } from "../shared/HoardClient.ts";
import { needsSites, NO_FEATURES } from "../shared/featureModel.ts";
import { ALL_SITES, normalizeServer, originPattern } from "../shared/url.ts";
import { OptionsMessage, Secret } from "./model.ts";
import { permissionTurn } from "./turn.ts";

/**
 * Asks Chrome for access to the server, and to every site when cookies should
 * be sent, then saves. The request comes first, before anything else is
 * awaited: Chrome allows it only shortly after the click.
 */
export class SaveSettings extends Command.Service<SaveSettings>()("extension/SaveSettings", {
  args: { server: Schema.String, apiKey: Secret, cookies: Schema.Boolean },
  success: OptionsMessage,
  // The versions and the dashboard follow what is saved.
  invalidates: () => [GetConnection, GetDashboard],
}) {
  /** Runs over permissions and storage. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* HostAccess;
      const store = yield* SettingsStore;
      const features = yield* FeatureStore;
      return ({ server, apiKey, cookies }) =>
        Effect.gen(function* () {
          const address = normalizeServer(server);
          const pattern = originPattern(address);
          if (pattern === null) {
            return OptionsMessage.FailedAction({ reason: "That is not a web address" });
          }
          const granted = yield* access.request(cookies ? [pattern, ...ALL_SITES] : [pattern]);
          if (!granted) {
            return OptionsMessage.FailedAction({
              reason: "Not saved: Chrome was not allowed to access the server",
            });
          }
          // Turning cookies off also takes the grant back, so it does not linger,
          // unless an automatic feature needs it.
          let lingers = false;
          if (!cookies && !needsSites(yield* features.load) && (yield* access.has(ALL_SITES))) {
            yield* access.remove(ALL_SITES);
            // Chrome subtracts by coverage, so the server's access may have gone
            // with it, if all sites had covered it. Ask again, still on the click.
            if (!(yield* access.has([pattern])) && !(yield* access.request([pattern]))) {
              return OptionsMessage.FailedAction({
                reason: "Not saved: removing access to all sites also removed access to the server",
              });
            }
            // Chrome may report success and keep the grant. Cookies stay off
            // either way, because the saved choice is checked as well.
            lingers = yield* access.has(ALL_SITES);
          }
          const previous = yield* store.load;
          yield* store.save({ server: address, apiKey, cookies });
          const old = Option.getOrNull(
            Option.map(previous, (settings) => originPattern(settings.server)),
          );
          if (old !== null && old !== pattern) yield* Effect.ignore(access.remove([old]));
          return OptionsMessage.SucceededAction({
            text: lingers
              ? "Settings saved. Chrome still lists access to all sites, but cookies will not be sent."
              : "Settings saved.",
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(OptionsMessage.FailedAction({ reason: error.reason })),
          ),
          permissionTurn.withPermit,
        );
    }),
  );
}

/** What a successful connection test says. Every key may use the jobs API. */
export const describeKey = (me: Caller): string =>
  me.kind === "key" ? `Connected as key "${me.name}".` : `Connected as admin "${me.username}".`;

/** Calls `GET /api/me` with the values in the form, saved or not. */
export class TestConnection extends Command.Service<TestConnection>()("extension/TestConnection", {
  args: { server: Schema.String, apiKey: Secret },
  success: OptionsMessage,
}) {
  /** Runs over permissions and Eden. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* HostAccess;
      const clients = yield* HoardClient;
      return ({ server, apiKey }) =>
        Effect.gen(function* () {
          const address = normalizeServer(server);
          const pattern = originPattern(address);
          if (pattern === null || !(yield* access.request([pattern]))) {
            return OptionsMessage.FailedAction({
              reason: "Chrome was not allowed to access the server",
            });
          }
          const client = clients.connect({ server: address, apiKey });
          const me = yield* request(() => client.api.me.get());
          return OptionsMessage.SucceededAction({ text: describeKey(me) });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(OptionsMessage.FailedAction({ reason: error.reason })),
          ),
        );
    }),
  );
}

/**
 * Back to first use: gives back every site access Chrome lists for the
 * extension (the server, all sites, and any host Test connection was granted),
 * then turns the automatic features off and forgets the capture rules, the
 * server, the key and the cookie choice. The access goes
 * first, and must be gone by Chrome's own account, so that a failure keeps the
 * settings.
 */
export class ResetSettings extends Command.Service<ResetSettings>()("extension/ResetSettings", {
  success: OptionsMessage,
  invalidates: () => [GetConnection, GetDashboard, GetFeatures, GetRules],
}) {
  /** Runs over permissions and storage. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* HostAccess;
      const store = yield* SettingsStore;
      const features = yield* FeatureStore;
      const rules = yield* RulesStore;
      return () =>
        Effect.gen(function* () {
          const origins = yield* access.granted;
          const removed = origins.length === 0 || (yield* access.remove(origins));
          // Chrome may report success and keep a grant, so ask it again.
          const kept = yield* access.granted;
          if (!removed || kept.length > 0) {
            return OptionsMessage.FailedAction({
              reason:
                "Not reset: Chrome kept its access to some sites, so the settings were kept. Try again, or remove the access on the extension's page in Chrome.",
            });
          }
          yield* features.save(NO_FEATURES);
          yield* access.removeApis(["downloads", "notifications"]);
          yield* rules.clear;
          yield* store.clear;
          return OptionsMessage.SucceededReset({ text: "Settings reset to defaults." });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(OptionsMessage.FailedAction({ reason: `Not reset: ${error.reason}` })),
          ),
          permissionTurn.withPermit,
        );
    }),
  );
}
