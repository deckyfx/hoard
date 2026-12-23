import { Context, type Effect } from "effect";

import type { ServerSettings } from "../../domain/Settings.ts";

/** The server's settings, kept in storage. Storage failures are defects. */
export class Settings extends Context.Service<
  Settings,
  {
    /** The settings now; the defaults until an admin changes them. */
    readonly get: Effect.Effect<ServerSettings>;
    /** Replaces the settings and returns them as stored. */
    set(settings: ServerSettings): Effect.Effect<ServerSettings>;
  }
>()("hoard/Settings") {}
