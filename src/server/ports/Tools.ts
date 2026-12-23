import { Context, type Effect } from "effect";

import type { ToolList } from "../../domain/Tools.ts";

/** The programs Hoard runs, and the version each answered with as the server started. */
export class Tools extends Context.Service<
  Tools,
  {
    /** Every program, in a fixed order; read at start, so asking spawns nothing. */
    readonly list: Effect.Effect<ToolList>;
  }
>()("hoard/Tools") {}
