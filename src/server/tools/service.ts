import { Effect, Layer } from "effect";

import type { ToolInfo } from "../../domain/Tools.ts";
import { Tools } from "../ports/Tools.ts";
import { checkCompanions } from "./companions.ts";
import type { ToolLocations } from "./paths.ts";
import { TOOL_SPECS, type ToolSpec } from "./specs.ts";
import { probeVersion, type ToolLocation, toolInfo, VERSION_TIMEOUT_MS } from "./version.ts";

/**
 * One program's entry: its version command, then, when that answered, whether
 * its companions are beside it (ffprobe beside ffmpeg). Never fails.
 */
const checkWithCompanions = (
  spec: ToolSpec,
  location: ToolLocation,
  timeoutMs: number,
): Effect.Effect<ToolInfo> =>
  Effect.promise(async () => {
    const probe = await probeVersion(spec, location.path, timeoutMs);
    const companions =
      probe.status === "ok" ? await checkCompanions(spec, location.path, timeoutMs) : null;
    return toolInfo(spec, location, companions ?? probe);
  });

/**
 * {@link Tools} that runs each program's version command once, as the Layer
 * is built, and answers every later request from that. A missing or broken
 * program, or one without its companions, is logged and listed with its
 * reason; it does not stop the start here (the aria2 engine checks its own
 * program and does; yt-dlp, ffmpeg and QuickJS-NG never stop it).
 *
 * @param locations - Where each program is, and who chose that place.
 * @param specs - The programs; {@link TOOL_SPECS} unless a test gives others.
 * @param timeoutMs - How long each version command may take.
 */
export const toolsLayer = (
  locations: ToolLocations,
  specs: ReadonlyArray<ToolSpec> = TOOL_SPECS,
  timeoutMs: number = VERSION_TIMEOUT_MS,
): Layer.Layer<Tools> =>
  Layer.effect(
    Tools,
    Effect.gen(function* () {
      const tools = yield* Effect.forEach(
        specs,
        (spec) => checkWithCompanions(spec, locations[spec.id], timeoutMs),
        { concurrency: "unbounded" },
      );
      for (const tool of tools) {
        if (tool.status !== "ok") console.warn(`${tool.name} is ${tool.status}: ${tool.reason}`);
      }
      return Tools.of({ list: Effect.succeed(tools) });
    }),
  );
