import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Health } from "../../../domain/Health.ts";
import { HealthApi } from "../services/HealthApi.ts";

/** Cached server health. */
export class GetHealth extends Query.Service<GetHealth>()("health/GetHealth", {
  args: {},
  success: Health,
  error: ApiError,
  staleTime: "10 seconds",
  // The header's dot follows the server while the page is open.
  refetchInterval: "30 seconds",
}) {
  /** Runs the query through {@link HealthApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* HealthApi;
      return () => api.get;
    }),
  );
}
