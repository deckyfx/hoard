import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { Watched, watchJob } from "../services/watchJob.ts";

/** One job, pushed by the server. */
export class WatchJob extends Query.StreamService<WatchJob>()("extension/WatchJob", {
  args: { id: Schema.String },
  success: Watched,
  error: ApiError,
}) {
  /** Follows the job through {@link watchJob}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => watchJob(api, id);
    }),
  );
}
