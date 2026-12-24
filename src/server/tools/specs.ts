/** What Hoard knows about each program it runs: its names, where the image keeps it and how to ask its version. */
import type { ToolId } from "../../domain/Tools.ts";

/** A program that must sit beside another, and how to ask its version, to know it starts. */
export interface Companion {
  /** The executable's file name, such as `ffprobe`. */
  readonly program: string;
  /** Arguments that make it print its version and exit 0. */
  readonly versionArgs: ReadonlyArray<string>;
  /** Reads the version from what it printed; `null` when the output is not recognised. */
  readonly parseVersion: (output: string) => string | null;
}

/** One program Hoard runs. */
export interface ToolSpec {
  readonly id: ToolId;
  /** Its own name, as the Tools page shows it. */
  readonly name: string;
  /** What it is for, the card's heading on the Tools page, such as `Streaming sites`. */
  readonly role: string;
  /** The executable's file name, such as `qjs`. */
  readonly program: string;
  /**
   * The image's folder for it under the tools folder (`/opt/hoard/tools`), with
   * the program and, for those fetched from GitHub, a `tool.json`.
   */
  readonly imageFolder: string;
  /**
   * Where the program is inside its folder, such as `bin/ffmpeg`; also where a
   * set folder is looked into first, for a tool with companions.
   */
  readonly inFolder: string;
  /**
   * Whether, without the image's copy, the program is looked for on the `PATH`
   * (aria2: Debian's package outside the image). The others are then missing.
   */
  readonly pathFallback: boolean;
  /**
   * Programs that must sit beside it and start, such as `ffprobe` beside
   * `ffmpeg`. A tool with companions may be set by the folder that holds them all.
   */
  readonly companions: ReadonlyArray<Companion>;
  /** Arguments that make it print its version and exit 0. */
  readonly versionArgs: ReadonlyArray<string>;
  /** Reads the version from what it printed; `null` when the output is not recognised. */
  readonly parseVersion: (output: string) => string | null;
  /** Whether the Tools page can update it. */
  readonly updatable: false;
}

/** The first line of some output, without its line ending or surrounding blanks. */
const firstLine = (output: string): string => output.split("\n", 1)[0]?.trim() ?? "";

/** Reads `pattern`'s first group from the first line of `output`. */
const fromFirstLine =
  (pattern: RegExp) =>
  (output: string): string | null =>
    pattern.exec(firstLine(output))?.[1] ?? null;

/**
 * aria2, for direct links. Updated with the Hoard image only: it has no
 * official static build. The image's `aria2/aria2c` links to Debian's package.
 */
export const ARIA2: ToolSpec = {
  id: "aria2",
  name: "aria2",
  role: "Direct downloads & torrents",
  program: "aria2c",
  imageFolder: "aria2",
  inFolder: "aria2c",
  pathFallback: true,
  companions: [],
  versionArgs: ["--version"],
  // `aria2 version 1.37.0`
  parseVersion: fromFirstLine(/^aria2 version (\d+(?:\.\d+)+)$/),
  updatable: false,
};

/**
 * yt-dlp, for YouTube and other sites. `yt-dlp --version` prints only the
 * version: a date, with the build time on nightly builds (`2026.12.22.232701`)
 * and sometimes a revision on stable ones (`2024.08.06`, `2024.07.25.1`).
 */
export const YTDLP: ToolSpec = {
  id: "ytdlp",
  name: "yt-dlp",
  role: "Streaming sites",
  program: "yt-dlp",
  imageFolder: "yt-dlp",
  inFolder: "yt-dlp",
  pathFallback: false,
  companions: [],
  versionArgs: ["--version"],
  parseVersion: fromFirstLine(/^(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)$/),
  updatable: false,
};

/**
 * ffmpeg with ffprobe beside it, for merging video and audio and for subtitles.
 * The image has BtbN/FFmpeg-Builds' shared build: `bin/ffmpeg` and `bin/ffprobe`,
 * which find `lib/` by their RPATH. The first line of `ffmpeg -version` is
 * `ffmpeg version <version> Copyright …`; the version is that one token, such
 * as `N-130592-g2f9b44c128-20261223` for an autobuild or `7.1.1-1+b1` for a
 * distribution's.
 */
export const FFMPEG: ToolSpec = {
  id: "ffmpeg",
  name: "ffmpeg",
  role: "Audio & video tools",
  program: "ffmpeg",
  imageFolder: "ffmpeg",
  inFolder: "bin/ffmpeg",
  pathFallback: false,
  companions: [
    {
      program: "ffprobe",
      versionArgs: ["-version"],
      parseVersion: fromFirstLine(/^ffprobe version (\S+)(?: |$)/),
    },
  ],
  versionArgs: ["-version"],
  parseVersion: fromFirstLine(/^ffmpeg version (\S+)(?: |$)/),
  updatable: false,
};

/**
 * QuickJS-NG's `qjs`, the JavaScript runtime yt-dlp runs YouTube's challenge
 * code in. `qjs --version` prints only the version, such as `0.19.0`. Releases
 * without that option print their help instead, which is not recognised.
 */
export const QUICKJS: ToolSpec = {
  id: "quickjs",
  name: "QuickJS-NG",
  role: "EJS engine",
  program: "qjs",
  imageFolder: "quickjs",
  inFolder: "qjs",
  pathFallback: false,
  companions: [],
  versionArgs: ["--version"],
  parseVersion: fromFirstLine(/^(\d+\.\d+\.\d+)$/),
  updatable: false,
};

/** Every program, in the order the Tools page lists them. */
export const TOOL_SPECS: ReadonlyArray<ToolSpec> = [ARIA2, YTDLP, FFMPEG, QUICKJS];
