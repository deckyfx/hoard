/**
 * Site plugins: small programs that find the media behind a page Hoard cannot
 * read by itself. A plugin is a GitHub release with two files: `package.json`,
 * whose `hoard` section says what it is for, and `plugin.js`, the program.
 */
import { Schema } from "effect";

/** Bounds of a plugin's files, of its run and of what it may answer. */
export const PLUGIN_LIMITS = {
  /** The release's `package.json`. */
  packageBytes: 64 * 1024,
  /** The release's `plugin.js`. */
  scriptBytes: 5 * 1024 * 1024,
  /** Everything a plugin may print in one run. */
  outputBytes: 1024 * 1024,
  /** How long it may take to find the media at an address. */
  resolveSeconds: 30,
  /** How long it may take to say what it is, as it is installed. */
  infoSeconds: 10,
  headers: 16,
  headerLength: 2048,
  urlLength: 8192,
  titleLength: 300,
  /** Of the media's `id`. */
  idLength: 300,
} as const;

/** The version of the contract between Hoard and its plugins. */
export const PLUGIN_API = 1;

/** A version as its release tag has it, after the `v`. */
const SEMVER = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/;

/** A repository as `owner/name`. */
export const SOURCE = /^(?!\.{1,2}\/)[A-Za-z0-9._-]{1,100}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** A release's tag: `v` and its version. */
export const TAG = /^v\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/;

/**
 * A host a plugin is for: `player.example` for that host alone, or
 * `*.player.example` for those under it. At least two labels, so nothing as
 * wide as `*.com`.
 */
export const HOST_PATTERN =
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** A plugin's short name, which is also its folder's. */
export const PluginId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
);

/** The hosts a plugin is for. */
const PluginMatch = Schema.Array(Schema.String.check(Schema.isPattern(HOST_PATTERN))).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32),
);

/** A name to show; plain text of one line. */
const shown = (max: number) =>
  // eslint-disable-next-line no-control-regex
  Schema.String.check(Schema.isPattern(/^[^\u0000-\u001f\u007f]+$/), Schema.isMaxLength(max));

/** The `hoard` section of a plugin's `package.json`. */
export const PluginManifest = Schema.Struct({
  api: Schema.Literal(PLUGIN_API),
  id: PluginId,
  name: shown(120),
  match: PluginMatch,
});

/** Decoded form of {@link PluginManifest}. */
export type PluginManifest = typeof PluginManifest.Type;

/** What Hoard reads of a plugin's `package.json`. */
export const PluginPackage = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(SEMVER)),
  main: Schema.Literal("plugin.js"),
  description: Schema.optionalKey(shown(500)),
  hoard: PluginManifest,
});

/** Decoded form of {@link PluginPackage}. */
export type PluginPackage = typeof PluginPackage.Type;

/** What `plugin.js` answers when asked what it is: its own manifest and version. */
export const PluginInfo = Schema.Struct({ ...PluginManifest.fields, version: Schema.String });

/** How the media is served, which decides what downloads it. */
export const PluginMediaKind = Schema.Literals(["file", "hls", "dash"]);

/** Decoded form of {@link PluginMediaKind}. */
export type PluginMediaKind = typeof PluginMediaKind.Type;

/** Headers a plugin may not set: Hoard's own business, or secrets that would follow a redirect. */
const RESERVED_HEADERS =
  /^(?:host|cookie|authorization|connection|content-length|transfer-encoding|te|upgrade|range|accept-encoding|proxy-.*)$/i;

/** The media a plugin found at an address. */
export const PluginMedia = Schema.Struct({
  url: Schema.String.check(
    Schema.isMaxLength(PLUGIN_LIMITS.urlLength),
    Schema.isPattern(/^https?:\/\/[^\u0000-\u0020]+$/),
  ),
  kind: PluginMediaKind,
  /** Sent with every request for the media. */
  headers: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.String.check(
        // eslint-disable-next-line no-control-regex
        Schema.isPattern(/^[^\u0000-\u001f\u007f]*$/),
        Schema.isMaxLength(PLUGIN_LIMITS.headerLength),
      ),
    ).check(
      // Here and not on the key: a record leaves out keys that fail a check instead of refusing them.
      Schema.makeFilter((headers) => {
        const names = Object.keys(headers);
        if (names.length > PLUGIN_LIMITS.headers) return "Too many headers";
        const bad = names.find(
          (name) => !/^[A-Za-z0-9-]{1,64}$/.test(name) || RESERVED_HEADERS.test(name),
        );
        return bad === undefined ? undefined : `A plugin may not set ${bad}`;
      }),
    ),
  ),
  /**
   * What tells this media from any other of the plugin's, the same each time it
   * is asked: a download that stopped goes on only with the media it began.
   * Without one it is the address, its query left out.
   */
  id: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(PLUGIN_LIMITS.idLength)),
    ),
  ),
  /** The video's title, to name the file by. */
  title: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(PLUGIN_LIMITS.titleLength))),
  ),
});

/** Decoded form of {@link PluginMedia}. */
export type PluginMedia = typeof PluginMedia.Type;

/** A plugin that is installed. */
export const InstalledPlugin = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.NullOr(Schema.String),
  match: Schema.Array(Schema.String),
  /** Its repository as `owner/name`; `null` for a folder that was copied in by hand. */
  source: Schema.NullOr(Schema.String),
  /** ISO 8601; `null` when it was copied in. */
  installedAt: Schema.NullOr(Schema.String),
  /** Whether Hoard uses it. */
  enabled: Schema.Boolean,
  /** The version "Go back" would bring back; `null` for none. */
  previousVersion: Schema.NullOr(Schema.String),
});

/** Decoded form of {@link InstalledPlugin}. */
export type InstalledPlugin = typeof InstalledPlugin.Type;

/** The answer of `GET /api/plugins`, by name. */
export const PluginList = Schema.Array(InstalledPlugin);

/** Decoded form of {@link PluginList}. */
export type PluginList = typeof PluginList.Type;

/** A release as it would be installed. Nothing of it has run. */
export const PluginPreview = Schema.Struct({
  source: Schema.String,
  tag: Schema.String,
  /** Whether it is the newest release, rather than one the address named. */
  latest: Schema.Boolean,
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.NullOr(Schema.String),
  match: Schema.Array(Schema.String),
  /** Stands for all of this; an install names it, so nothing else than what was shown is installed. */
  digest: Schema.String,
  /** The version installed now; `null` when it is not. */
  installed: Schema.NullOr(Schema.String),
  /** The hosts the installed version was not for. All of them when it is not installed. */
  added: Schema.Array(Schema.String),
});

/** Decoded form of {@link PluginPreview}. */
export type PluginPreview = typeof PluginPreview.Type;

/** A plugin of the market: who makes it, and what it is for. */
export const MarketPlugin = Schema.Struct({
  id: PluginId,
  source: Schema.String.check(Schema.isPattern(SOURCE)),
  name: shown(120),
  description: shown(500),
});

/** Decoded form of {@link MarketPlugin}. */
export type MarketPlugin = typeof MarketPlugin.Type;

/** The market's file, `market/plugins.json` in Hoard's repository. */
export const MarketFile = Schema.Struct({
  plugins: Schema.Array(MarketPlugin).check(Schema.isMaxLength(500)),
});

/** The answer of `GET /api/plugins/market`. */
export const PluginMarket = Schema.Struct({
  plugins: Schema.Array(MarketPlugin),
  /** `false` when the newest list could not be read, and this is the one Hoard came with. */
  current: Schema.Boolean,
});

/** Decoded form of {@link PluginMarket}. */
export type PluginMarket = typeof PluginMarket.Type;

/** The answer of `GET /api/plugins/sites`: the hosts plugins in use are for, for the extension. */
export const PluginSites = Schema.Struct({ match: Schema.Array(Schema.String) });

/** Decoded form of {@link PluginSites}. */
export type PluginSites = typeof PluginSites.Type;

/** Whether one of `match` is for `host`. */
export const matchesHost = (match: ReadonlyArray<string>, host: string): boolean => {
  const name = host.toLowerCase().replace(/\.$/, "");
  return match.some((pattern) =>
    pattern.startsWith("*.") ? name.endsWith(pattern.slice(1)) : name === pattern,
  );
};

/** A host both patterns are for, or `null`: two plugins must not be for one host. */
export const sharedHost = (
  one: ReadonlyArray<string>,
  other: ReadonlyArray<string>,
): string | null =>
  one.find((a) =>
    other.some((b) => {
      if (a === b) return true;
      // Two wildcards meet when one's hosts are all under the other.
      const [inA, inB] = [a.replace(/^\*/, "x"), b.replace(/^\*/, "x")];
      return matchesHost([a], inB) || matchesHost([b], inA);
    }),
  ) ?? null;

/** No plugin is installed under this id. */
export class PluginNotFound extends Schema.TaggedError<PluginNotFound>()("PluginNotFound", {
  id: Schema.String,
}) {}

/** Another plugin change is running. */
export class PluginBusy extends Schema.TaggedError<PluginBusy>()("PluginBusy", {}) {}

/** The plugin, or its address, is not one Hoard takes. `reason` is safe to show. */
export class PluginRefused extends Schema.TaggedError<PluginRefused>()("PluginRefused", {
  reason: Schema.String,
}) {}

/** GitHub could not be asked, or the files could not be stored. `reason` is safe to show. */
export class PluginUnavailable extends Schema.TaggedError<PluginUnavailable>()(
  "PluginUnavailable",
  { reason: Schema.String },
) {}
