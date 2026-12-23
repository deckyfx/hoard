/** The keys page's Commands: making and revoking keys. */
import { Effect, Redacted, Schema } from "effect";
import { Command } from "effect/ui";

import { KeysMessage } from "./components/model.ts";
import { ListKeys } from "./queries/ListKeys.ts";
import { KeysApi } from "./services/KeysApi.ts";

/** Makes a key. Its secret comes back once, in the message only. */
export class CreateKey extends Command.Service<CreateKey>()("keys/CreateKey", {
  args: { name: Schema.String },
  success: KeysMessage,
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
              KeysMessage.SucceededCreateKey({ name: key.name, secret: Redacted.make(secret) }),
            onFailure: ({ status, reason }) => KeysMessage.FailedCreateKey({ status, reason }),
          }),
        );
    }),
  );
}

/** Revokes a key. Its jobs keep running. */
export class RevokeKey extends Command.Service<RevokeKey>()("keys/RevokeKey", {
  args: { name: Schema.String },
  success: KeysMessage,
  invalidates: () => [ListKeys],
}) {
  /** Runs through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return ({ name }) =>
        api.revoke(name).pipe(
          Effect.match({
            onSuccess: (key) => KeysMessage.SucceededRevokeKey({ name: key.name }),
            onFailure: ({ status, reason }) => KeysMessage.FailedRevokeKey({ status, reason }),
          }),
        );
    }),
  );
}
