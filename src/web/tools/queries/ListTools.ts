import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { ToolList } from "../../../domain/Tools.ts";
import { ToolsApi } from "../services/ToolsApi.ts";

/** The programs Hoard runs. The server reads their versions once, as it starts. */
export class ListTools extends Query.Service<ListTools>()("tools/ListTools", {
  args: {},
  success: ToolList,
  error: ApiError,
  staleTime: "1 minute",
}) {
  /** Runs the query through {@link ToolsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ToolsApi;
      return () => api.list;
    }),
  );
}
