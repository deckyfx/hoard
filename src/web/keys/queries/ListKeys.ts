import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import { KeysApi } from "../services/KeysApi.ts";

/**
 * Every API key, revoked ones included, oldest first. The downloads list
 * reads it too, to say which key added a job and whether it is revoked.
 */
export class ListKeys extends Query.Service<ListKeys>()("keys/ListKeys", {
  args: {},
  success: Schema.Array(ApiKeyInfo),
  error: ApiError,
  // Last use changes at most once a minute.
  staleTime: "30 seconds",
}) {
  /** Runs the query through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return () => api.list;
    }),
  );
}
