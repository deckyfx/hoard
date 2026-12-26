import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { PluginMarket } from "../../../domain/Plugin.ts";
import { PluginsApi } from "../services/PluginsApi.ts";

/** The curated plugins, as the server last read them. */
export class ListMarket extends Query.Service<ListMarket>()("plugins/ListMarket", {
  args: {},
  success: PluginMarket,
  error: ApiError,
  staleTime: "1 minute",
}) {
  /** Runs the query through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return () => api.market;
    }),
  );
}
