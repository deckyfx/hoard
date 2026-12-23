import { Effect, Layer } from "effect";

import type { ToolId } from "../../domain/Tools.ts";
import { Tools } from "../ports/Tools.ts";
import { TOOL_SPECS, type ToolSpec } from "./specs.ts";
import { checkTool, type ToolLocation, VERSION_TIMEOUT_MS } from "./version.ts";

/** Where each program is. */
export type ToolLocations = Readonly<Record<ToolId, ToolLocation>>;

/**
 * {@link Tools} that runs each program's version command once, as the Layer
 * is built, and answers every later request from that. A missing or broken
 * program is logged and listed with its reason; it does not stop the start
 * here (the aria2 engine checks its own program and does).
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
        (spec) => checkTool(spec, locations[spec.id], timeoutMs),
        { concurrency: "unbounded" },
      );
      for (const tool of tools) {
        if (tool.status !== "ok") console.warn(`${tool.name} is ${tool.status}: ${tool.reason}`);
      }
      return Tools.of({ list: Effect.succeed(tools) });
    }),
  );
