import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { JobLogEntry } from "../../../domain/Job.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** How often an open log asks the server again. */
const POLL_INTERVAL = "2 seconds";

/**
 * What happened to one job, oldest first. It polls while the Details dialog
 * shows it, and stops once the job is gone or the sign-in has ended.
 */
export class GetJobLog extends Query.Service<GetJobLog>()("downloads/GetJobLog", {
  args: { id: Schema.String },
  success: Schema.Array(JobLogEntry),
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.error(result), ({ status }) => status === 401 || status === 404)
      ? undefined
      : POLL_INTERVAL,
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => api.log(id);
    }),
  );
}
