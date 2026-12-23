/** What Hoard knows about each program it runs: its names and how to ask its version. */
import type { ToolId } from "../../domain/Tools.ts";

/** One program Hoard runs. */
export interface ToolSpec {
  readonly id: ToolId;
  /** Its own name, as the Tools page shows it. */
  readonly name: string;
  /** What Hoard uses it for. */
  readonly role: string;
  /** Arguments that make it print its version and exit 0. */
  readonly versionArgs: ReadonlyArray<string>;
  /** Reads the version from what it printed; `null` when the output is not recognised. */
  readonly parseVersion: (output: string) => string | null;
  /** Whether the Tools page can update it. */
  readonly updatable: false;
}

/** The first line of `aria2c --version`: `aria2 version 1.37.0`. */
const ARIA2_VERSION = /^aria2 version (\d+(?:\.\d+)+)$/;

/** aria2, for direct links. Updated with the Hoard image only: it has no official static build. */
export const ARIA2: ToolSpec = {
  id: "aria2",
  name: "aria2",
  role: "Direct links",
  versionArgs: ["--version"],
  parseVersion: (output) => ARIA2_VERSION.exec(output.split("\n", 1)[0]?.trim() ?? "")?.[1] ?? null,
  updatable: false,
};

/** Every program, in the order the Tools page lists them. */
export const TOOL_SPECS: ReadonlyArray<ToolSpec> = [ARIA2];
