import { Context, type Effect } from "effect";

import type { ServerSettings, SettingsChange } from "../../domain/Settings.ts";
import type { EjsEngine } from "../../domain/Tools.ts";

/** The server's settings, kept in storage. Storage failures are defects. */
export class Settings extends Context.Service<
  Settings,
  {
    /** The settings now; the defaults until an admin changes them. */
    readonly get: Effect.Effect<ServerSettings>;
    /** Stores the settings given, leaves the others, and returns all as stored. */
    set(change: SettingsChange): Effect.Effect<ServerSettings>;
    /** The EJS runtime chosen on the Tools page; QuickJS-NG until one is chosen. */
    readonly ejsEngine: Effect.Effect<EjsEngine>;
    /** Stores the EJS runtime and returns it as stored. */
    setEjsEngine(engine: EjsEngine): Effect.Effect<EjsEngine>;
  }
>()("hoard/Settings") {}
