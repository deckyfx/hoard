/** Calls that change something, sent one after the other whatever page they come from. */
import { Duration, Effect, Semaphore } from "effect";

import { ApiError } from "../../domain/ApiError.ts";

/** How long a call may hold up the ones behind it. */
const TURN_LIMIT = Duration.seconds(30);

/**
 * Makes a queue for calls whose order matters, such as saves of the same
 * setting: the last one made is the last to reach the server. Make it in the
 * Layer the callers share.
 *
 * A call that waits or runs is finished even when the page that made it is
 * left: a Command ends with its page, so it must not wait in the Command's own
 * `mode: "queue"`, which drops what has not started. One that gets no answer
 * fails after {@link TURN_LIMIT}, so it can't block the rest. Should the network
 * still deliver that one later, it counts as made then, and the page shows the
 * old value until it reads again. The choice can be made again.
 */
export const makeTurns = Effect.map(
  Semaphore.make(1),
  (turn) =>
    <A>(call: Effect.Effect<A, ApiError>): Effect.Effect<A, ApiError> =>
      call.pipe(
        Effect.timeoutOrElse({
          duration: TURN_LIMIT,
          orElse: () =>
            Effect.fail(
              new ApiError({ status: 0, reason: "The server did not answer in time. Try again." }),
            ),
        }),
        turn.withPermit,
        Effect.uninterruptible,
      ),
);
