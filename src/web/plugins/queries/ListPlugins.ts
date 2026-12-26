import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { PluginList } from "../../../domain/Plugin.ts";
import { PluginsApi } from "../services/PluginsApi.ts";

/** The plugins installed. */
export class ListPlugins extends Query.Service<ListPlugins>()("plugins/ListPlugins", {
  args: {},
  success: PluginList,
  error: ApiError,
  staleTime: "1 minute",
}) {
  /** Runs the query through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return () => api.list;
    }),
  );
}
