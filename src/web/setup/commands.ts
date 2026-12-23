/** The wizard's Commands: making the admin, the extension's key, and handing over the session. */
import { Effect, Redacted, Schema } from "effect";
import { Command } from "effect/ui";

import { ListKeys } from "../keys/queries/ListKeys.ts";
import { KeysApi } from "../keys/services/KeysApi.ts";
import { GetSession } from "../session/queries/GetSession.ts";
import { SessionState } from "../session/services/SessionApi.ts";
import { SetupMessage } from "./components/model.ts";
import { SetupApi } from "./services/SetupApi.ts";
import { Secret } from "./validation.ts";

/** Makes the first admin. The key, the password and the answer never leave the message. */
export class SetUp extends Command.Service<SetUp>()("setup/SetUp", {
  args: { setupKey: Secret, username: Schema.String, password: Secret },
  success: SetupMessage,
}) {
  /** Runs through {@link SetupApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SetupApi;
      return ({ setupKey, username, password }) =>
        api.setUp(setupKey, username, password).pipe(
          Effect.match({
            onSuccess: (made) => SetupMessage.SucceededSetUp({ username: made }),
            onFailure: (error) =>
              error._tag === "WrongSetupKey"
                ? SetupMessage.RejectedKey({ reason: error.reason })
                : SetupMessage.FailedSetUp({ status: error.status, reason: error.reason }),
          }),
        );
    }),
  );
}

/** Makes the extension's key through the admin's new session. */
export class MakeExtensionKey extends Command.Service<MakeExtensionKey>()("setup/MakeKey", {
  args: { name: Schema.String },
  success: SetupMessage,
  invalidates: () => [ListKeys],
}) {
  /** Runs through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return ({ name }) =>
        api.create(name).pipe(
          Effect.match({
            onSuccess: ({ key, secret }) =>
              SetupMessage.SucceededMakeKey({ name: key.name, secret: Redacted.make(secret) }),
            onFailure: ({ status, reason }) => SetupMessage.FailedMakeKey({ status, reason }),
          }),
        );
    }),
  );
}

/** Ends the wizard: the session the setup made becomes the dashboard's, with no second sign-in. */
export class FinishSetup extends Command.Service<FinishSetup>()("setup/FinishSetup", {
  args: { username: Schema.String },
  success: SetupMessage,
  invalidates: () => [GetSession],
  writes: (_, { username }) => [GetSession.set({}, SessionState.SignedIn({ username }))],
}) {
  /** Nothing to run: the write is the work. */
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.succeed(SetupMessage.FinishedSetup())),
  );
}
