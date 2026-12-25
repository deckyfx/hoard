/**
 * What Hoard knows about each program it runs: its names, where the image
 * keeps it, how to ask its version and where its updates come from.
 */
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

/** The machine types GitHub releases are built for, by `process.arch`. */
export type Arch = "x64" | "arm64";

/** This machine's type, or `null` when no release is built for it. */
export const hostArch = (): Arch | null =>
  process.arch === "x64" || process.arch === "arm64" ? process.arch : null;

/**
 * How a release's download is checked: against a line of a checksum file of
 * the same release (`SHA2-256SUMS`), or against the SHA-256 `digest` GitHub's
 * releases API gives each asset.
 */
export type ChecksumSource =
  { readonly kind: "file"; readonly name: (asset: string) => string } | { readonly kind: "digest" };

/**
 * How a download becomes the program's folder: `file`, the asset is the
 * program; `ffmpeg`, a `.tar.xz` of BtbN's shared build, of which only
 * `bin/ffmpeg`, `bin/ffprobe` and the libraries are kept; `zip`, a zip of
 * which only the program is kept.
 */
export type Unpack = "file" | "ffmpeg" | "zip";

/** Where a program's updates come from on GitHub, and how one is checked and installed. */
export interface Updater {
  /** The fixed repository, such as `quickjs-ng/quickjs`. */
  readonly repo: string;
  /**
   * `latest`: the repository's latest release. `newest`: the newest of its
   * recent releases whose tag matches {@link tag}, for a repository whose
   * latest release is a moving tag (BtbN's `latest`).
   */
  readonly pick: "latest" | "newest";
  /** What a release's tag must look like. Tags name folders, so the pattern allows no `/`. */
  readonly tag: RegExp;
  /**
   * The asset for a machine type: a pattern matched against the whole name,
   * whose first group, when it has one, is the build it holds.
   */
  readonly asset: (arch: Arch) => RegExp;
  readonly checksum: ChecksumSource;
  readonly unpack: Unpack;
  /** The version the Tools page names, from the tag and the asset's build. */
  readonly versionOf: (tag: string, build: string | undefined) => string;
  /** Whether what the new copy printed is that version, so the right program was installed. */
  readonly printed: (printed: string, version: string) => boolean;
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
  /** How the Tools page updates it from GitHub; `null` for aria2, which follows the image. */
  readonly updater: Updater | null;
  /** Whether the image has no copy, so the Tools page installs it: Deno. */
  readonly onDemand: boolean;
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
  updater: null,
  onDemand: false,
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
  // The nightly channel; its tags carry the build time.
  updater: {
    repo: "yt-dlp/yt-dlp-nightly-builds",
    pick: "latest",
    tag: /^\d{4}\.\d{2}\.\d{2}\.\d+$/,
    asset: (arch) => (arch === "x64" ? /^yt-dlp_linux$/ : /^yt-dlp_linux_aarch64$/),
    checksum: { kind: "file", name: () => "SHA2-256SUMS" },
    unpack: "file",
    versionOf: (tag) => tag,
    printed: (printed, version) => printed === version,
  },
  onDemand: false,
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
  // Dated autobuilds only, never the moving `latest`; master's shared build, whose name holds
  // the build that `ffmpeg -version` prints before the build date.
  updater: {
    repo: "BtbN/FFmpeg-Builds",
    pick: "newest",
    tag: /^autobuild-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/,
    asset: (arch) =>
      arch === "x64"
        ? /^ffmpeg-(N-\d+-g[0-9a-f]+)-linux64-gpl-shared\.tar\.xz$/
        : /^ffmpeg-(N-\d+-g[0-9a-f]+)-linuxarm64-gpl-shared\.tar\.xz$/,
    checksum: { kind: "file", name: () => "checksums.sha256" },
    unpack: "ffmpeg",
    versionOf: (tag, build) => build ?? tag,
    printed: (printed, version) => printed === version || printed.startsWith(`${version}-`),
  },
  onDemand: false,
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
  updater: {
    repo: "quickjs-ng/quickjs",
    pick: "latest",
    tag: /^v\d+\.\d+\.\d+$/,
    asset: (arch) => (arch === "x64" ? /^qjs-linux-x86_64$/ : /^qjs-linux-aarch64$/),
    checksum: { kind: "digest" },
    unpack: "file",
    versionOf: (tag) => tag.slice(1),
    printed: (printed, version) => printed === version,
  },
  onDemand: false,
};

/**
 * Deno, which runs YouTube's challenge code instead of QuickJS-NG when chosen.
 * Never in the image: installed from the Tools page onto the data volume. The
 * first line of `deno --version` is `deno 2.9.10 (stable, release, …)`.
 */
export const DENO: ToolSpec = {
  id: "deno",
  name: "Deno",
  role: "EJS engine, fallback",
  program: "deno",
  imageFolder: "deno",
  inFolder: "deno",
  pathFallback: false,
  companions: [],
  versionArgs: ["--version"],
  parseVersion: fromFirstLine(/^deno (\d+\.\d+\.\d+)(?: |$)/),
  updater: {
    repo: "denoland/deno",
    pick: "latest",
    tag: /^v\d+\.\d+\.\d+$/,
    asset: (arch) =>
      arch === "x64"
        ? /^deno-x86_64-unknown-linux-gnu\.zip$/
        : /^deno-aarch64-unknown-linux-gnu\.zip$/,
    checksum: { kind: "file", name: (asset) => `${asset}.sha256sum` },
    unpack: "zip",
    versionOf: (tag) => tag.slice(1),
    printed: (printed, version) => printed === version,
  },
  onDemand: true,
};

/** Every program, in the order the Tools page lists them. */
export const TOOL_SPECS: ReadonlyArray<ToolSpec> = [ARIA2, YTDLP, FFMPEG, QUICKJS, DENO];
