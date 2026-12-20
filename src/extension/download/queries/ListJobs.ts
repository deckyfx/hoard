import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Job } from "../../../domain/Job.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** The server's jobs, newest first. */
export class ListJobs extends Query.Service<ListJobs>()("extension/ListJobs", {
  args: {},
  success: Schema.Array(Job),
  error: ApiError,
  staleTime: "0 seconds",
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return () => api.list;
    }),
  );
}
