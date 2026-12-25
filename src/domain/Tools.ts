import { Schema } from "effect";

/**
 * The programs Hoard runs: `aria2` for direct links, `ytdlp` for YouTube and
 * other sites, `ffmpeg` (with ffprobe) for merging and subtitles, `quickjs`
 * (QuickJS-NG's `qjs`), which runs YouTube's challenge code for yt-dlp, and
 * `deno`, which can do that instead once it is installed from the Tools page.
 */
export const ToolId = Schema.Literals(["aria2", "ytdlp", "ffmpeg", "quickjs", "deno"]);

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
 * package); `data`, an update (or Deno's install) made from the Tools page,
 * kept in the tools folder on the data volume; `path`, aria2c found on the
 * `PATH` because the image's link is not there (outside the image); or `env`,
 * a path the operator set with the tool's variable ({@link TOOL_ENV_VARS}).
 */
export const ToolSource = Schema.Literals(["image", "data", "path", "env"]);

/** Decoded form of {@link ToolSource}. */
export type ToolSource = typeof ToolSource.Type;

/** The variable that sets each program's path, which the Tools page names. */
export const TOOL_ENV_VARS: Readonly<Record<ToolId, string>> = {
  aria2: "ARIA2C_PATH",
  ytdlp: "YTDLP_PATH",
  ffmpeg: "FFMPEG_PATH",
  quickjs: "QJS_PATH",
  deno: "DENO_PATH",
};

/** The release a copy of a program was built from, as its `tool.json` says. */
export const ToolRelease = Schema.Struct({
  /** The release's tag, such as `autobuild-2026-12-23-12-40` or `v0.19.0`. */
  tag: Schema.String,
  /** When the release was published, as an ISO 8601 time. */
  publishedAt: Schema.String,
});

/** Decoded form of {@link ToolRelease}. */
export type ToolRelease = typeof ToolRelease.Type;

/** The newest release on GitHub, as the last check for updates found it. */
export const ToolLatest = Schema.Struct({
  /**
   * The version it holds, as the Tools page names it: the tag for yt-dlp, the
   * build (such as `N-130592-g2f9b44c128`) for ffmpeg, the number for QuickJS-NG and Deno.
   */
  version: Schema.String,
  /** When the release was published, as an ISO 8601 time. */
  publishedAt: Schema.String,
  /** When Hoard asked GitHub, as an ISO 8601 time. Answers are kept for 10 minutes. */
  checkedAt: Schema.String,
});

/** Decoded form of {@link ToolLatest}. */
export type ToolLatest = typeof ToolLatest.Type;

/** One program as `GET /api/tools` reports it. */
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
   * The release the copy in use came from; `null` for aria2 (from apt), for a
   * copy set by its variable or found on the `PATH`, and when the copy has no
   * readable `tool.json`.
   */
  release: Schema.NullOr(ToolRelease),
  /**
   * Whether the Tools page can check for and install updates: yt-dlp, ffmpeg,
   * QuickJS-NG and Deno, unless set by their variable. aria2 updates only with the image.
   */
  updatable: Schema.Boolean,
  /** Whether the image has no copy, so it is installed from the Tools page: Deno. */
  onDemand: Schema.Boolean,
  /** `false` only while such a program is not installed; its card offers Install then. */
  installed: Schema.Boolean,
  /** When the update in use (source `data`) was installed, as an ISO 8601 time; else `null`. */
  updatedAt: Schema.NullOr(Schema.String),
  /**
   * An update on the data volume that is not used because the image's copy is
   * newer; `null` when there is none, or it is the one in use.
   */
  unusedUpdate: Schema.NullOr(ToolRelease),
  /** What the last check for updates found; `null` until checked. */
  latest: Schema.NullOr(ToolLatest),
});

/** Decoded form of {@link ToolInfo}. */
export type ToolInfo = typeof ToolInfo.Type;

/** The answer of `GET /api/tools`, one entry per program, in a fixed order. */
export const ToolList = Schema.Array(ToolInfo);

/** Decoded form of {@link ToolList}. */
export type ToolList = typeof ToolList.Type;

/** The answer of `POST /api/tools/:id/update`. */
export const UpdatedTool = Schema.Struct({
  tool: ToolInfo,
  /** How many running downloads were restarted after it, when asked; else 0. */
  restarted: Schema.Finite,
});

/** Decoded form of {@link UpdatedTool}. */
export type UpdatedTool = typeof UpdatedTool.Type;

/**
 * The JavaScript runtime yt-dlp runs YouTube's challenge code (EJS) in:
 * QuickJS-NG from the image, or Deno once it is installed.
 */
export const EjsEngine = Schema.Literals(["quickjs", "deno"]);

/** Decoded form of {@link EjsEngine}. */
export type EjsEngine = typeof EjsEngine.Type;

/** The EJS choice, as `GET /api/tools/ejs` reports it and `PUT` takes it. */
export const EjsSetting = Schema.Struct({ engine: EjsEngine });

/** Decoded form of {@link EjsSetting}. */
export type EjsSetting = typeof EjsSetting.Type;

/** No such program. */
export class ToolNotFound extends Schema.TaggedError<ToolNotFound>()("ToolNotFound", {
  id: Schema.String,
}) {}

/** The program is not updated from the Tools page; `reason` says why, in plain words. */
export class ToolNotUpdatable extends Schema.TaggedError<ToolNotUpdatable>()("ToolNotUpdatable", {
  id: ToolId,
  reason: Schema.String,
}) {}

/** Another update, check or removal of the same program is running. */
export class ToolBusy extends Schema.TaggedError<ToolBusy>()("ToolBusy", { id: ToolId }) {}

/** The update asked for another version than the newest GitHub now has. */
export class ToolVersionChanged extends Schema.TaggedError<ToolVersionChanged>()(
  "ToolVersionChanged",
  { id: ToolId, latest: Schema.String },
) {}

/**
 * GitHub could not be asked, the download failed or did not match its
 * checksum, or the new copy did not run; `reason` says which, in plain words.
 * Nothing was changed.
 */
export class ToolUpdateFailed extends Schema.TaggedError<ToolUpdateFailed>()("ToolUpdateFailed", {
  id: ToolId,
  reason: Schema.String,
}) {}

/** Deno was chosen for EJS while it is not installed or does not run. */
export class EjsEngineUnavailable extends Schema.TaggedError<EjsEngineUnavailable>()(
  "EjsEngineUnavailable",
  { engine: EjsEngine },
) {}
