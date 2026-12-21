import { Effect } from "effect";
import { Command, Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { SessionApi, SessionState } from "../services/SessionApi.ts";

/**
 * Whether an admin exists and who is signed in. It changes only through the
 * dashboard's own sign-in and sign-out, which write it, and a 401 anywhere,
 * which refetches it.
 */
export class GetSession extends Query.Service<GetSession>()("session/GetSession", {
  args: {},
  success: SessionState,
  error: ApiError,
  staleTime: "Infinity",
}) {
  /** Runs the query through {@link SessionApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SessionApi;
      return () => api.current;
    }),
  );
}

/**
 * Asks the server again where the dashboard stands: after a 401, or after
 * the server could not be reached.
 */
export class RecheckSession extends Command.Service<RecheckSession>()("session/RecheckSession", {
  invalidates: () => [GetSession],
}) {
  /** Nothing to run: the invalidation is the work. */
  static readonly layer = this.toLayer(() => Effect.void);
}
