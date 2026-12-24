/** Programs that must sit beside another one, such as ffprobe beside ffmpeg. */
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { ToolSpec } from "./specs.ts";
import { type Probe, probeVersion, VERSION_TIMEOUT_MS } from "./version.ts";

/**
 * Whether the spec's companions are beside the program at `path` and start:
 * each must be a file (through links) whose version command answers, as the
 * program's own does. `null` when they all do (or the spec has none), else a
 * `missing` or `broken` probe saying which one and why.
 *
 * @param spec - The program, with its companions.
 * @param path - Where the program is: a path, or a bare name looked up on the `PATH`.
 * @param timeoutMs - How long each companion's version command may take.
 */
export const checkCompanions = async (
  spec: ToolSpec,
  path: string,
  timeoutMs: number = VERSION_TIMEOUT_MS,
): Promise<Probe | null> => {
  if (spec.companions.length === 0) return null;
  const program = path.includes("/") ? resolve(path) : Bun.which(path);
  // Not found at all: its own version command already says so.
  if (program === null) return null;
  const folder = dirname(program);
  for (const companion of spec.companions) {
    const beside = join(folder, companion.program);
    let isFile: boolean;
    try {
      isFile = statSync(beside).isFile();
    } catch {
      return {
        status: "missing",
        reason: `${companion.program} was not found beside ${spec.program}: nothing at ${beside}.`,
      };
    }
    if (!isFile) return { status: "broken", reason: `${beside} is not a file.` };
    const probe = await probeVersion(companion, beside, timeoutMs);
    if (probe.status !== "ok") return probe;
  }
  return null;
};
