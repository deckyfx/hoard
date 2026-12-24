import { Context, type Effect } from "effect";

import type {
  EjsEngine,
  EjsEngineUnavailable,
  EjsSetting,
  ToolBusy,
  ToolId,
  ToolInfo,
  ToolList,
  ToolNotUpdatable,
  ToolUpdateFailed,
  ToolVersionChanged,
} from "../../domain/Tools.ts";

/**
 * The programs Hoard runs: the version each answered with, and their updates
 * from the Tools page. One check, update or removal runs at a time per
 * program; another one asked for meanwhile fails with {@link ToolBusy}.
 */
export class Tools extends Context.Service<
  Tools,
  {
    /** Every program, in a fixed order; read at start and after each change, so asking spawns nothing. */
    readonly list: Effect.Effect<ToolList>;
    /**
     * Asks GitHub for the program's newest release, unless asked in the last
     * 10 minutes, and returns the program with it as `latest`.
     */
    check(id: ToolId): Effect.Effect<ToolInfo, ToolNotUpdatable | ToolBusy | ToolUpdateFailed>;
    /**
     * Installs the newest release onto the data volume and uses it from the
     * next spawn on; running downloads keep the copy they started with. With
     * `version`, fails with {@link ToolVersionChanged} when the newest is
     * another one. Installs Deno the first time.
     */
    update(
      id: ToolId,
      version: string | undefined,
    ): Effect.Effect<ToolInfo, ToolNotUpdatable | ToolBusy | ToolUpdateFailed | ToolVersionChanged>;
    /**
     * Stops using the update on the data volume: the image's copy is used again
     * (Deno is removed). Its folder is deleted at a later start, as a running
     * download may still use it. Choosing Deno for EJS falls back to QuickJS-NG.
     */
    removeUpdate(
      id: ToolId,
    ): Effect.Effect<ToolInfo, ToolNotUpdatable | ToolBusy | ToolUpdateFailed>;
    /** Which runtime yt-dlp is to run YouTube's challenge code in. */
    readonly ejs: Effect.Effect<EjsSetting>;
    /** Chooses the EJS runtime; Deno only while it is installed and runs. */
    setEjs(engine: EjsEngine): Effect.Effect<EjsSetting, EjsEngineUnavailable>;
  }
>()("hoard/Tools") {}
