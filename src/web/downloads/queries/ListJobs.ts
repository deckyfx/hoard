import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Job } from "../../../domain/Job.ts";
import { isSignedOut } from "../../shared/request.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** How often a watched job list asks the server again. */
export const POLL_INTERVAL = "1500 millis";

/**
 * The server's jobs, newest first.
 *
 * Polling is a stopgap until the server streams every job's changes: today
 * its event stream follows one job, and one stream per row would use up the
 * caller's stream slots. The cache polls only while something shows the
 * list, the tab is visible and the browser is online, and stops after a
 * 401, since the sign-in form replaces the list then.
 */
export class ListJobs extends Query.Service<ListJobs>()("downloads/ListJobs", {
  args: {},
  success: Schema.Array(Job),
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.error(result), isSignedOut) ? undefined : POLL_INTERVAL,
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return () => api.list;
    }),
  );
}
