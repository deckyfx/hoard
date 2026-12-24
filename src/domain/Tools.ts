import { Schema } from "effect";

/** The programs Hoard runs. More join as their engines arrive. */
export const ToolId = Schema.Literals(["aria2"]);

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
 * Where the program comes from: `image`, Hoard's own copy, at its fixed path in
 * the Docker image; `env`, a path the operator set with the tool's variable
 * ({@link TOOL_ENV_VARS}); or `path`, the first of that name on the `PATH`, as
 * when Hoard runs outside the image with no variable set.
 */
export const ToolSource = Schema.Literals(["image", "env", "path"]);

/** Decoded form of {@link ToolSource}. */
export type ToolSource = typeof ToolSource.Type;

/** The variable that sets each program's path, which the Tools page names. */
export const TOOL_ENV_VARS: Readonly<Record<ToolId, string>> = { aria2: "ARIA2C_PATH" };

/** One program as `GET /api/tools` reports it. Read once, as the server starts. */
export const ToolInfo = Schema.Struct({
  id: ToolId,
  /** Its own name, such as `aria2`. */
  name: Schema.String,
  /** What Hoard uses it for, such as `Direct links`. */
  role: Schema.String,
  /** Such as `1.37.0`; `null` unless {@link status} is `ok`. */
  version: Schema.NullOr(Schema.String),
  status: ToolStatus,
  /** Why it is missing or broken, in plain words; `null` when `ok`. */
  reason: Schema.NullOr(Schema.String),
  source: ToolSource,
  /** Whether the Tools page can update it. aria2 only updates with the image. */
  updatable: Schema.Literal(false),
});

/** Decoded form of {@link ToolInfo}. */
export type ToolInfo = typeof ToolInfo.Type;

/** The answer of `GET /api/tools`, one entry per program, in a fixed order. */
export const ToolList = Schema.Array(ToolInfo);

/** Decoded form of {@link ToolList}. */
export type ToolList = typeof ToolList.Type;
