/** Where each program is: the operator's variable, else Hoard's own copy, with the release it came from. */
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { Option, Schema } from "effect";

import type { ToolId, ToolRelease } from "../../domain/Tools.ts";
import { ARIA2, FFMPEG, QUICKJS, type ToolSpec, YTDLP } from "./specs.ts";
import type { ToolLocation } from "./version.ts";

/** Where each program is. */
export type ToolLocations = Readonly<Record<ToolId, ToolLocation>>;

/** The paths the operator set, by tool; an empty or absent one means Hoard's own copy. */
export type ToolPins = Readonly<Partial<Record<ToolId, string>>>;

/**
 * The `tool.json` the image build writes beside each program
 * (`src/scripts/fetch-tools.sh`): the release it came from and the SHA-256 it
 * was checked against.
 */
export const ToolManifest = Schema.Struct({
  version: Schema.String,
  tag: Schema.String,
  publishedAt: Schema.String,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});

/** Decoded form of {@link ToolManifest}. */
export type ToolManifest = typeof ToolManifest.Type;

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(ToolManifest));

/**
 * The release named by `tool.json` in `folder`. `null` when there is none, and
 * also, with a warning, when it cannot be read or is not a valid `tool.json`:
 * the program still runs, only its release is not shown.
 *
 * @param folder - The folder that holds the program and its `tool.json`.
 */
export const readRelease = (folder: string): ToolRelease | null => {
  const file = join(folder, "tool.json");
  let text: string;
  try {
    // Only a regular file is read: a pipe or a device there could hold the start.
    if (!statSync(file).isFile()) {
      console.warn(`${file} is not a file; its release is not shown.`);
      return null;
    }
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      console.warn(`${file} could not be read (${String(code)}); its release is not shown.`);
    }
    return null;
  }
  return Option.match(decodeManifest(text), {
    onNone: () => {
      console.warn(`${file} is not a valid tool.json; its release is not shown.`);
      return null;
    },
    onSome: ({ tag, publishedAt }) => ({ tag, publishedAt }),
  });
};

/**
 * Whether a regular file is there, through links, and may be run; a broken
 * link, a folder or a file without the execute bit is not.
 */
const runnable = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * A set path. For a tool with companions a folder means the program in it:
 * laid out as the image's (`bin/ffmpeg`), else directly inside (`ffmpeg`).
 */
const pinnedPath = (spec: ToolSpec, pin: string): string => {
  if (spec.companions.length === 0) return pin;
  try {
    if (!statSync(pin).isDirectory()) return pin;
  } catch {
    // Nothing there: the version command says so.
    return pin;
  }
  // Absolute, so a folder such as "." never becomes a bare name looked up on the PATH.
  const laidOut = resolve(pin, spec.inFolder);
  return existsSync(laidOut) ? laidOut : resolve(pin, spec.program);
};

/**
 * Where one program is. A set path wins (source `env`); else Hoard's own copy
 * in its folder under `imageDir`, with the release from the `tool.json` there
 * (source `image`). Only aria2 falls back to the `PATH` when that copy is not
 * a file it may run (source `path`); for the others the image's place stays, and the
 * version command says it is missing.
 *
 * @param spec - The program.
 * @param pin - The path the operator set; empty or `undefined` when unset.
 * @param imageDir - The image's tools folder: `TOOLS_IMAGE_DIR`, `/opt/hoard/tools` unless set.
 */
export const toolLocation = (
  spec: ToolSpec,
  pin: string | undefined,
  imageDir: string,
): ToolLocation => {
  if (pin) return { path: pinnedPath(spec, pin), source: "env", release: null };
  const folder = join(imageDir, spec.imageFolder);
  const path = join(folder, spec.inFolder);
  if (spec.pathFallback && !runnable(path)) {
    return { path: spec.program, source: "path", release: null };
  }
  return { path, source: "image", release: readRelease(folder) };
};

/**
 * Where every program is; see {@link toolLocation}.
 *
 * @param pins - The paths the operator set, by tool.
 * @param imageDir - The image's tools folder.
 */
export const toolLocations = (pins: ToolPins, imageDir: string): ToolLocations => ({
  aria2: toolLocation(ARIA2, pins.aria2, imageDir),
  ytdlp: toolLocation(YTDLP, pins.ytdlp, imageDir),
  ffmpeg: toolLocation(FFMPEG, pins.ffmpeg, imageDir),
  quickjs: toolLocation(QUICKJS, pins.quickjs, imageDir),
});
