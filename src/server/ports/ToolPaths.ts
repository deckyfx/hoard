import { Context, type Effect } from "effect";

import type { EjsEngine, ToolId } from "../../domain/Tools.ts";

/** The runtime yt-dlp is to run YouTube's challenge code in, for `--js-runtimes <engine>:<path>`. */
export interface JsRuntime {
  readonly engine: EjsEngine;
  readonly path: string;
}

/**
 * Where each program is now, for engines to ask at every spawn, so an update
 * from the Tools page needs no restart. Paths are the copy's own versioned
 * folder, never the `current` link: a process started with one keeps it to
 * the end, whatever is updated meanwhile.
 */
export class ToolPaths extends Context.Service<
  ToolPaths,
  {
    /**
     * The program to run: a path, or for aria2 found on the `PATH` a bare name.
     * For ffmpeg, the `ffmpeg` program; ffprobe is beside it.
     */
    path(id: ToolId): Effect.Effect<string>;
    /**
     * The EJS runtime chosen on the Tools page and its path: Deno when chosen
     * and working, else QuickJS-NG.
     */
    readonly jsRuntime: Effect.Effect<JsRuntime>;
  }
>()("hoard/ToolPaths") {}
