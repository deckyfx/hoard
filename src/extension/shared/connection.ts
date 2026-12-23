/** Whether the saved server answers, and accepts the saved key: what the popup and the options page show. */
import { Effect, Option, Schema } from "effect";
import { Query, UiSchema } from "effect/ui";

import type { ApiError } from "../../domain/ApiError.ts";
import { Health } from "../../domain/Health.ts";
import { HoardClient, request } from "./HoardClient.ts";
import { SettingsStore } from "./Browser.ts";
import type { Settings } from "./Settings.ts";
import { dashboardUrl } from "./url.ts";

/** How things stand between this browser and its server. */
export const Connection = UiSchema.TaggedEnum({
  /** Nothing saved yet. */
  NoServer: {},
  /** The address did not answer as a Hoard server; `reason` says how. */
  Unreachable: { server: Schema.String, reason: Schema.String },
  /** The server answered, and refused the key. */
  WrongKey: { server: Schema.String, version: Schema.String },
  Connected: { server: Schema.String, version: Schema.String },
});

/** Decoded form of {@link Connection}. */
export type Connection = typeof Connection.Type;

/** What a connection reads as in a pill: its words and its colour. */
export interface ConnectionPill {
  readonly text: string;
  readonly tone: "success" | "danger" | "warning" | "neutral";
}

/** The pill's words and colour for each state. */
export const connectionPill = (connection: Connection): ConnectionPill =>
  Connection.match(connection, {
    NoServer: (): ConnectionPill => ({ text: "No server set", tone: "neutral" }),
    Unreachable: (): ConnectionPill => ({ text: "Can't reach the server", tone: "warning" }),
    WrongKey: (): ConnectionPill => ({ text: "Wrong key", tone: "danger" }),
    Connected: ({ version }): ConnectionPill => ({
      text: `Connected · v${version}`,
      tone: "success",
    }),
  });

/** The saved server's address, or `null` when none is saved. */
export const serverOf = (connection: Connection): string | null =>
  connection._tag === "NoServer" ? null : connection.server;

/** The server's version, when it answered its health check. */
export const serverVersion = (connection: Connection): string | null =>
  connection._tag === "Connected" || connection._tag === "WrongKey" ? connection.version : null;

/** The dashboard of the saved server, or `null` when there is none to open. */
export const dashboardOf = (connection: Connection): string | null => {
  const server = serverOf(connection);
  return server === null ? null : dashboardUrl(server);
};

/**
 * Asks the server's health check (no key needed) for its version, then
 * `GET /api/me` with the key. A failed health check means the address is
 * wrong or the server is down; a refused `me`, that the key is wrong.
 */
export const checkConnection = Effect.fnUntraced(function* (
  settings: Pick<Settings, "server" | "apiKey">,
) {
  const client = (yield* HoardClient).connect(settings);
  const { server } = settings;
  const unreachable = (error: ApiError) =>
    Connection.Unreachable({
      server,
      reason:
        error.status === 0
          ? "No answer. Check the address, and that Hoard is running."
          : error.reason,
    });
  return yield* request(() => client.api.health.get()).pipe(
    Effect.matchEffect({
      onFailure: (error) => Effect.succeed(unreachable(error)),
      onSuccess: (body) =>
        Option.match(Schema.decodeOption(Health)(body), {
          onNone: () =>
            Effect.succeed(
              Connection.Unreachable({ server, reason: "That address is not a Hoard server." }),
            ),
          onSome: ({ version }) =>
            request(() => client.api.me.get()).pipe(
              Effect.match({
                onSuccess: () => Connection.Connected({ server, version }),
                onFailure: (error) =>
                  error.status === 401 || error.status === 403
                    ? Connection.WrongKey({ server, version })
                    : unreachable(error),
              }),
            ),
        }),
    }),
  );
});

/** The saved server's connection, asked afresh each time a page shows it. */
export class GetConnection extends Query.Service<GetConnection>()("extension/GetConnection", {
  args: {},
  success: Connection,
  staleTime: "0 seconds",
}) {
  /** Reads the saved settings, then asks the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* SettingsStore;
      const clients = yield* HoardClient;
      return () =>
        store.load.pipe(
          Effect.flatMap(
            Option.match({
              onNone: (): Effect.Effect<Connection> => Effect.succeed(Connection.NoServer()),
              onSome: (saved) =>
                checkConnection(saved).pipe(Effect.provideService(HoardClient, clients)),
            }),
          ),
          Effect.catch(({ reason }) =>
            Effect.succeed(Connection.Unreachable({ server: "", reason })),
          ),
        );
    }),
  );
}
