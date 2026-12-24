import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { EjsSetting } from "../../../domain/Tools.ts";
import { ToolsApi } from "../services/ToolsApi.ts";

/** The runtime yt-dlp runs YouTube's challenge code in, as saved on the server. */
export class GetEjs extends Query.Service<GetEjs>()("tools/GetEjs", {
  args: {},
  success: EjsSetting,
  error: ApiError,
  staleTime: "1 minute",
}) {
  /** Runs the query through {@link ToolsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ToolsApi;
      return () => api.ejs;
    }),
  );
}
