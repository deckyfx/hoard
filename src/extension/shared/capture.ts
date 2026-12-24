/** The pause switch, as a query and a command for the popup. */
import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";

import { CaptureSwitch } from "./Browser.ts";

/**
 * Whether Hoard is paused; `null` when Chrome cannot read the switch. The
 * service worker then drops right clicks, so the popup must not say "on".
 */
export class GetPaused extends Query.Service<GetPaused>()("extension/GetPaused", {
  args: {},
  success: Schema.NullOr(Schema.Boolean),
  staleTime: "0 seconds",
}) {
  /** Reads the switch. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const capture = yield* CaptureSwitch;
      return () => capture.paused.pipe(Effect.orElseSucceed(() => null));
    }),
  );
}

/**
 * Pauses Hoard or turns it back on. The switch is read again afterwards, so a
 * write Chrome refused shows as the state that is really stored.
 */
export class SetPaused extends Command.Service<SetPaused>()("extension/SetPaused", {
  args: { paused: Schema.Boolean },
  invalidates: () => [GetPaused],
}) {
  /** Writes the switch. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const capture = yield* CaptureSwitch;
      return ({ paused }) => Effect.ignore(capture.setPaused(paused));
    }),
  );
}
