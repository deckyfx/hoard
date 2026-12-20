import { Context, Effect, Layer } from "effect";

import type { ApiError } from "../../../domain/ApiError.ts";
import type { Health } from "../../../domain/Health.ts";
import { ApiClient } from "../../../client/ApiClient.ts";
import { fromEden } from "../../../client/fromEden.ts";

/** Reads the server's health. */
export class HealthApi extends Context.Service<
  HealthApi,
  { readonly get: Effect.Effect<Health, ApiError> }
>()("hoard/HealthApi") {
  /** Implementation over the Eden client. */
  static readonly layer = Layer.effect(
    HealthApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return { get: fromEden(() => client.api.health.get()) };
    }),
  );
}
