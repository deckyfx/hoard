import { Effect } from "effect";

import { ApiError } from "../domain/ApiError.ts";

/** The parts of an Eden Treaty response the adapter reads. */
interface EdenResponse {
  readonly data: {} | null;
  readonly error: object | null;
  readonly status: number;
}

/**
 * Turns an Eden `{ data, error }` call into an Effect. This is the only place
 * the UI reads that shape.
 *
 * @param request - Starts the call. It runs once per Effect execution.
 * @returns The response data, or an {@link ApiError}.
 */
export const fromEden = <R extends EdenResponse>(
  request: () => PromiseLike<R>,
): Effect.Effect<NonNullable<R["data"]>, ApiError> =>
  Effect.tryPromise({
    try: request,
    catch: (cause) => new ApiError({ status: 0, reason: String(cause) }),
  }).pipe(
    Effect.flatMap((response) =>
      response.error === null && response.data !== null
        ? Effect.succeed(response.data)
        : Effect.fail(
            new ApiError({
              status: response.status,
              reason: `The server answered ${response.status}`,
            }),
          ),
    ),
  );
