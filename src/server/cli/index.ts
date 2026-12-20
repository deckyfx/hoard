import { Console, Effect } from "effect";

import type { ApiKeys } from "../ports/ApiKeys.ts";

/**
 * Runs `hoard key <create|list|revoke> …`. Stub until it is built.
 *
 * @param args - Arguments after `key`.
 */
export const runKeyCommand = (args: ReadonlyArray<string>): Effect.Effect<void, never, ApiKeys> =>
  Console.log(`key commands are not implemented: ${args.join(" ")}`);
