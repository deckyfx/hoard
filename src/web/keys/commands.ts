/** The keys page's Commands: making and deleting keys. */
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

/** Deletes a key: whatever uses it stops working at once. Its jobs keep running. */
export class DeleteKey extends Command.Service<DeleteKey>()("keys/DeleteKey", {
  args: { name: Schema.String },
  success: KeysMessage,
  invalidates: () => [ListKeys],
}) {
  /** Runs through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return ({ name }) =>
        api.remove(name).pipe(
          Effect.match({
            onSuccess: (key) => KeysMessage.SucceededDeleteKey({ name: key.name }),
            onFailure: ({ status, reason }) => KeysMessage.FailedDeleteKey({ status, reason }),
          }),
        );
    }),
  );
}
