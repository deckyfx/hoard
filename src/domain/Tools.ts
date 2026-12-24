import { Schema } from "effect";

/**
 * The programs Hoard runs: `aria2` for direct links, `ytdlp` for YouTube and
 * other sites, `ffmpeg` (with ffprobe) for merging and subtitles, and
 * `quickjs` (QuickJS-NG's `qjs`), which runs YouTube's challenge code for yt-dlp.
 */
export const ToolId = Schema.Literals(["aria2", "ytdlp", "ffmpeg", "quickjs"]);

/** Decoded form of {@link ToolId}. */
export type ToolId = typeof ToolId.Type;

/**
 * Whether a program answered its version command: `ok`, `missing` (nothing at
 * its path) or `broken` (it is there but did not run, failed, timed out or
 * printed something else).
 */
export const ToolStatus = Schema.Literals(["ok", "missing", "broken"]);

/** Decoded form of {@link ToolStatus}. */
export type ToolStatus = typeof ToolStatus.Type;

/**
 * Where the program comes from: `image`, Hoard's own copy under the image's
 * tools folder (`/opt/hoard/tools`; aria2 there is a link to Debian's
 * package); `path`, aria2c found on the `PATH` because the image's link is not
 * there (outside the image); or `env`, a path the operator set with the tool's
 * variable ({@link TOOL_ENV_VARS}).
 */
export const ToolSource = Schema.Literals(["image", "path", "env"]);

/** Decoded form of {@link ToolSource}. */
export type ToolSource = typeof ToolSource.Type;

/** The variable that sets each program's path, which the Tools page names. */
export const TOOL_ENV_VARS: Readonly<Record<ToolId, string>> = {
  aria2: "ARIA2C_PATH",
  ytdlp: "YTDLP_PATH",
  ffmpeg: "FFMPEG_PATH",
  quickjs: "QJS_PATH",
};

/** The release Hoard's own copy of a program was built from, as its `tool.json` says. */
export const ToolRelease = Schema.Struct({
  /** The release's tag, such as `autobuild-2026-12-23-12-40` or `v0.19.0`. */
  tag: Schema.String,
  /** When the release was published, as an ISO 8601 time. */
  publishedAt: Schema.String,
});

/** Decoded form of {@link ToolRelease}. */
export type ToolRelease = typeof ToolRelease.Type;

/** One program as `GET /api/tools` reports it. Read once, as the server starts. */
export const ToolInfo = Schema.Struct({
  id: ToolId,
  /** Its own name, such as `aria2`. */
  name: Schema.String,
  /** What it is for, such as `Direct downloads & torrents`: the card's heading. */
  role: Schema.String,
  /** Such as `1.37.0`; `null` unless {@link status} is `ok`. */
  version: Schema.NullOr(Schema.String),
  status: ToolStatus,
  /** Why it is missing or broken, in plain words; `null` when `ok`. */
  reason: Schema.NullOr(Schema.String),
  source: ToolSource,
  /**
   * The release the image's copy came from; `null` for aria2 (from apt), for a
   * copy set by its variable or found on the `PATH`, and when the copy has no
   * readable `tool.json`.
   */
  release: Schema.NullOr(ToolRelease),
  /** Whether the Tools page can update it. None can yet; aria2 only ever updates with the image. */
  updatable: Schema.Literal(false),
});

/** Decoded form of {@link ToolInfo}. */
export type ToolInfo = typeof ToolInfo.Type;

/** The answer of `GET /api/tools`, one entry per program, in a fixed order. */
export const ToolList = Schema.Array(ToolInfo);

/** Decoded form of {@link ToolList}. */
export type ToolList = typeof ToolList.Type;
