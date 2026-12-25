/** Runs a program's version command and says what it found, in plain words. */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { Effect } from "effect";

import type { ToolInfo, ToolLatest, ToolRelease, ToolSource } from "../../domain/Tools.ts";
import { childEnvironment } from "../engines/aria2.ts";
import { hostArch, type ToolSpec } from "./specs.ts";

/** How long a version command may take before it counts as broken. */
export const VERSION_TIMEOUT_MS = 15_000;

/** The most output read from a version command; the rest is dropped. */
const MAX_OUTPUT_BYTES = 64 * 1024;

/** The most of an unrecognised first line a reason quotes. */
const MAX_QUOTED = 120;

/** Where one program is, and who chose that place. */
export interface ToolLocation {
  /** A path, or a bare name looked up on the `PATH`. */
  readonly path: string;
  readonly source: ToolSource;
  /** The release Hoard's own copy came from, from its `tool.json`; `null` when unknown. */
  readonly release: ToolRelease | null;
  /** `false` only for a program the image does not have (Deno) before the Tools page installs it. */
  readonly installed: boolean;
  /** When the update in use (source `data`) was installed; `null` otherwise or when unknown. */
  readonly installedAt: string | null;
  /** An update on the data volume passed over for the image's newer copy; else `null`. */
  readonly unusedUpdate: ToolRelease | null;
}

/** What the version check of a program the image does not have says before it is installed. */
export const NOT_INSTALLED: Probe = {
  status: "missing",
  reason: "Not installed. Install it from this page to use it.",
};

/** What a version command found: a version, or why there is none. */
export type Probe =
  | { readonly status: "ok"; readonly version: string }
  | { readonly status: "missing" | "broken"; readonly reason: string };

/** Reads at most {@link MAX_OUTPUT_BYTES} from a reader, then stops reading. */
const readCapped = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> => {
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = MAX_OUTPUT_BYTES - read;
    text += decoder.decode(value.subarray(0, room), { stream: true });
    read += Math.min(value.byteLength, room);
    if (read >= MAX_OUTPUT_BYTES) {
      await reader.cancel();
      break;
    }
  }
  return text + decoder.decode();
};

/**
 * Kills a version command and everything it started, such as a background
 * child a wrapper left behind. The group may already be gone.
 */
const stopGroup = (child: Bun.Subprocess): void => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Nothing left in the group.
  }
  child.kill("SIGKILL");
};

/** A line of output fit to quote: no control characters, and not too long. */
const quotable = (line: string): string => {
  const plain = line.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return plain.length > MAX_QUOTED ? `${plain.slice(0, MAX_QUOTED)}…` : plain;
};

/** Why a program could not be started, from the spawn error's code. */
const notStarted = (path: string, code: string | undefined): Probe => {
  // The file is there (by its path, or on the PATH for a bare name), so what
  // was not found is what it needs to start: the interpreter of its #! line,
  // or its dynamic loader.
  const there = path.includes("/")
    ? existsSync(path)
    : Bun.which(path, { PATH: Bun.env["PATH"] ?? "" }) !== null;
  if (code === "ENOENT" && there) {
    return {
      status: "broken",
      reason: `${path} could not be started: its interpreter or loader is missing.`,
    };
  }
  if (code === "ENOENT") {
    return {
      status: "missing",
      reason: path.includes("/") ? `Nothing found at ${path}.` : `${path} is not on the PATH.`,
    };
  }
  const why = code === "EACCES" ? "permission denied" : (code ?? "unknown error");
  return { status: "broken", reason: `${path} could not be started: ${why}.` };
};

/**
 * Runs `path` with the spec's version arguments and reads its version. Never
 * fails: a program that is not there is `missing`; one that cannot start,
 * exits non-zero, is killed after `timeoutMs` or prints something else is
 * `broken`, with the reason.
 *
 * @param spec - The program's names and version command.
 * @param path - A path (made absolute when relative) or a bare name for the `PATH`.
 * @param timeoutMs - How long it may take.
 */
export const probeVersion = async (
  spec: Pick<ToolSpec, "versionArgs" | "parseVersion">,
  path: string,
  timeoutMs: number = VERSION_TIMEOUT_MS,
): Promise<Probe> => {
  const program = path.includes("/") ? resolve(path) : path;
  let child: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    child = Bun.spawn([program, ...spec.versionArgs], {
      stdio: ["ignore", "pipe", "ignore"],
      env: childEnvironment(),
      // Its own process group, so a timeout can stop everything it started.
      detached: true,
    });
  } catch (error) {
    const code =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
    return notStarted(program, code);
  }

  const reader = child.stdout.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The deadline covers the exit and the output together: a program can exit
  // and leave a child of its own holding the output open, which would keep a
  // read waiting for its end, and the server from starting.
  const deadline = new Promise<"timeout">((done) => {
    timer = setTimeout(() => done("timeout"), timeoutMs);
  });
  try {
    const answer = await Promise.race([Promise.all([readCapped(reader), child.exited]), deadline]);
    if (answer === "timeout") {
      // Neither is awaited: whatever holds the output must not hold the start.
      stopGroup(child);
      reader.cancel().catch(() => undefined);
      return {
        status: "broken",
        reason: `${program} did not answer within ${timeoutMs / 1000} seconds.`,
      };
    }
    const [output, exitCode] = answer;
    if (child.signalCode !== null) {
      return { status: "broken", reason: `${program} was stopped by ${child.signalCode}.` };
    }
    if (exitCode !== 0) {
      return { status: "broken", reason: `${program} exited with status ${exitCode}.` };
    }
    const version = spec.parseVersion(output);
    if (version !== null) return { status: "ok", version };
    const first = quotable(output.split("\n", 1)[0] ?? "");
    return {
      status: "broken",
      reason:
        first === ""
          ? `${program} printed no version.`
          : `${program} printed an unrecognised version: "${first}".`,
    };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Whether the Tools page may update the program: it has an updater, its path
 * is not the operator's, and GitHub has builds for this machine.
 */
export const updatableAt = (spec: ToolSpec, location: ToolLocation): boolean =>
  spec.updater !== null && location.source !== "env" && hostArch() !== null;

/**
 * A program's entry for `GET /api/tools`, from its spec, its place, what its
 * version command found and what the last check for updates found.
 */
export const toolInfo = (
  spec: ToolSpec,
  location: ToolLocation,
  probe: Probe,
  latest: ToolLatest | null = null,
): ToolInfo => ({
  id: spec.id,
  name: spec.name,
  role: spec.role,
  version: probe.status === "ok" ? probe.version : null,
  status: probe.status,
  reason: probe.status === "ok" ? null : probe.reason,
  source: location.source,
  release: location.release,
  updatable: updatableAt(spec, location),
  onDemand: spec.onDemand,
  installed: location.installed,
  updatedAt: location.source === "data" ? location.installedAt : null,
  unusedUpdate: location.unusedUpdate,
  latest,
});

/** {@link probeVersion} as an Effect that never fails, turned into the program's entry. */
export const checkTool = (
  spec: ToolSpec,
  location: ToolLocation,
  timeoutMs: number = VERSION_TIMEOUT_MS,
): Effect.Effect<ToolInfo> =>
  Effect.promise(() => probeVersion(spec, location.path, timeoutMs)).pipe(
    Effect.map((probe) => toolInfo(spec, location, probe)),
  );
