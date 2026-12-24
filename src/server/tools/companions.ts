/** Programs that must sit beside another one, such as ffprobe beside ffmpeg. */
import { accessSync, constants, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { ToolSpec } from "./specs.ts";
import type { Probe } from "./version.ts";

/**
 * Whether the spec's companions are beside the program at `path` and can be
 * run: `null` when they are (or the spec has none), else a `missing` or
 * `broken` probe saying which one and where it was looked for.
 *
 * @param spec - The program, with its companions.
 * @param path - Where the program is: a path, or a bare name looked up on the `PATH`.
 */
export const checkCompanions = (spec: ToolSpec, path: string): Probe | null => {
  if (spec.companions.length === 0) return null;
  const program = path.includes("/") ? resolve(path) : Bun.which(path);
  // Not found at all: its own version command already says so.
  if (program === null) return null;
  const folder = dirname(program);
  for (const companion of spec.companions) {
    const beside = join(folder, companion);
    if (!existsSync(beside)) {
      return {
        status: "missing",
        reason: `${companion} was not found beside ${spec.program}: nothing at ${beside}.`,
      };
    }
    try {
      accessSync(beside, constants.X_OK);
    } catch {
      return { status: "broken", reason: `${beside} could not be started: permission denied.` };
    }
  }
  return null;
};
