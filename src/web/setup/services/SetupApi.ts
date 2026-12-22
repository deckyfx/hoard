import { Context, Effect, Layer, Redacted, Schema } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import { formatDuration } from "../../shared/format.ts";
import { type Explain, request } from "../../shared/request.ts";

/** The server's own address as the browser reaches it, such as `http://192.168.1.5:3000`. */
export class ServerAddress extends Context.Service<ServerAddress, string>()(
  "hoard/web/ServerAddress",
) {
  /** The page's origin: the address to give the extension, whatever proxy sits in front. */
  static readonly layerBrowser = Layer.sync(ServerAddress, () => window.location.origin);
}

/** The server did not accept the setup key: the wizard goes back to ask for it again. */
export class WrongSetupKey extends Schema.TaggedError<WrongSetupKey>()("WrongSetupKey", {
  reason: Schema.String,
}) {}

/** What a wrong key means, in words the person can act on. */
const WRONG_KEY =
  "That is not the setup key this server printed when it started. Copy it again from the server log or the setup-key file.";

/** What a refused setup means. */
const explainSetup: Explain = ({ status, error, retryAfterSeconds }) => {
  if (status === 403 && error === "SetupKeyWrong") return WRONG_KEY;
  if (status === 409) return "This server already has an admin. Sign in instead.";
  if (status === 429) {
    return retryAfterSeconds === null
      ? "The server is busy right now. Try again in a moment."
      : `Too many wrong keys. Try again in ${formatDuration(retryAfterSeconds, "en")}.`;
  }
  return null;
};

/** The first-run calls: making the first admin. The extension's key goes through `KeysApi`. */
export class SetupApi extends Context.Service<
  SetupApi,
  {
    /**
     * `POST /api/setup`: makes the first admin and signs them in (the server sets the
     * session cookie). Returns the username. A wrong key fails with {@link WrongSetupKey}.
     */
    setUp(
      setupKey: Redacted.Redacted<string>,
      username: string,
      password: Redacted.Redacted<string>,
    ): Effect.Effect<string, ApiError | WrongSetupKey>;
  }
>()("hoard/web/SetupApi") {
  /** Implementation over the Eden client. */
  static readonly layer = Layer.effect(
    SetupApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        setUp: (setupKey, username, password) =>
          request(
            () =>
              client.api.setup.post({
                setupKey: Redacted.value(setupKey),
                username,
                password: Redacted.value(password),
              }),
            explainSetup,
          ).pipe(
            Effect.map((signedIn) => signedIn.username),
            Effect.catchIf(
              (error): error is ApiError => error.status === 403 && error.reason === WRONG_KEY,
              (error) => Effect.fail(new WrongSetupKey({ reason: error.reason })),
            ),
          ),
      };
    }),
  );
}
