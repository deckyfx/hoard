import { Effect } from "effect";

import { ApiError } from "../domain/ApiError.ts";

/** The parts of an Eden Treaty response the adapter reads. */
interface EdenResponse {
  readonly data: object | string | number | boolean | null;
  readonly error: object | null;
  readonly status: number;
  /** Absent when nothing answered; Eden then makes up `status` 503. */
  readonly response?: Response | undefined;
}

/**
 * Turns an Eden `{ data, error }` call into an Effect. This is the only place
 * the UI reads that shape.
 *
 * @param request - Starts the call. It runs once per Effect execution.
 * @returns The response data, or an {@link ApiError} whose status is 0 when no
 *   readable response arrived. Eden rejects an unparseable body before it gives
 *   out the status.
 */
export const fromEden = <R extends EdenResponse>(
  request: () => PromiseLike<R>,
): Effect.Effect<NonNullable<R["data"]>, ApiError> =>
  Effect.tryPromise({
    try: request,
    catch: (cause) => new ApiError({ status: 0, reason: String(cause) }),
  }).pipe(
    Effect.flatMap((result) => {
      if (result.error === null && result.data !== null) return Effect.succeed(result.data);
      return Effect.fail(
        result.error !== null && result.response === undefined
          ? new ApiError({ status: 0, reason: "The server did not answer" })
          : new ApiError({
              status: result.status,
              reason: `The server answered ${result.status}`,
            }),
      );
    }),
  );
