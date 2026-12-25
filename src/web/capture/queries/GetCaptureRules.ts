import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { CaptureRules } from "../../../domain/Capture.ts";
import { CaptureApi } from "../services/CaptureApi.ts";

/** What extensions take over from the browser, as the server keeps it. */
export class GetCaptureRules extends Query.Service<GetCaptureRules>()("capture/GetCaptureRules", {
  args: {},
  success: CaptureRules,
  error: ApiError,
  staleTime: "30 seconds",
}) {
  /** Runs the query through {@link CaptureApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* CaptureApi;
      return () => api.get;
    }),
  );
}
