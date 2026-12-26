import { SUBTITLE_FORMATS } from "./streams.ts";
import { Schema } from "effect";

import { BYPASS_KEYS, type Features as FeaturesModel } from "./featureModel.ts";

/**
 * Where the server is, the key to use it, and whether cookies go with a
 * download. The key is redacted so it never shows up in message logs, devtools
 * or errors. `cookies` is the owner's choice for this server; Chrome's grant
 * for all sites is a second condition, and both must hold.
 */
export const Settings = Schema.Struct({
  server: Schema.String,
  apiKey: Schema.Redacted(Schema.String),
  cookies: Schema.Boolean,
});

/** Decoded form of {@link Settings}. */
export type Settings = typeof Settings.Type;

/** Chrome's identity of the cookie partition a frame is in. */
export const PartitionKey = Schema.Struct({
  topLevelSite: Schema.optionalKey(Schema.String),
  hasCrossSiteAncestor: Schema.optionalKey(Schema.Boolean),
});

/** Decoded form of {@link PartitionKey}. */
export type PartitionKey = typeof PartitionKey.Type;

/**
 * What was sent: a `link` (or an image, video or sound) to download as it is,
 * a `page`, which the server looks up first to offer what can be taken from it,
 * or a `stream` Hoard found on a page, looked up the same way.
 */
export const PendingKind = Schema.Literals(["link", "page", "stream"]);

/** A separate subtitle file a page loaded. */
export const SubtitleFile = Schema.Struct({
  url: Schema.String,
  format: Schema.Literals(SUBTITLE_FORMATS),
  /** The origin of the document that loaded it, and that document's cookie partition. */
  frameUrl: Schema.NullOr(Schema.String),
  partitionKey: Schema.NullOr(PartitionKey),
});

/** Decoded form of {@link SubtitleFile}. */
export type SubtitleFile = typeof SubtitleFile.Type;

/** A frame in a page, with the cookie partition Chrome reports for it, `null` when unknown. */
export const PageFrame = Schema.Struct({
  url: Schema.String,
  partitionKey: Schema.NullOr(PartitionKey),
});

/** Decoded form of {@link PageFrame}. */
export type PageFrame = typeof PageFrame.Type;

/** A download waiting to be confirmed. It never holds cookies. */
export const PendingDownload = Schema.Struct({
  /** Absent in entries from before pages could be sent: a link. */
  kind: Schema.optionalKey(PendingKind),
  url: Schema.String,
  /** The top-level page the click happened on; for a page, the page itself. */
  pageUrl: Schema.String,
  /** The frame the link is in (or, for a page, the frame sent), when it is not the page itself. */
  frameUrl: Schema.NullOr(Schema.String),
  /** Cookie store of the tab, which differs in incognito windows. */
  storeId: Schema.NullOr(Schema.String),
  /**
   * The partition of the frame that was clicked, as Chrome reports it (Chrome
   * 132 and newer). `null` when Chrome can't say, and then no partitioned
   * cookie is sent.
   */
  partitionKey: Schema.NullOr(PartitionKey),
  /**
   * For a stream, the title of its page: the stream itself has no name. For a
   * download taken over from Chrome, the name Chrome gave the file. For a page,
   * its title, for a player found in it.
   */
  title: Schema.optionalKey(Schema.String),
  /** For a stream, the separate subtitle files the page loaded. */
  subtitles: Schema.optionalKey(Schema.Array(SubtitleFile)),
  /**
   * For a page, the frames in it: a plugin of the server may
   * be for the player one of them shows. Gone once that is settled.
   */
  frames: Schema.optionalKey(Schema.Array(PageFrame)),
  /** Taken over from Chrome, which can have it back. */
  caught: Schema.optionalKey(Schema.Boolean),
});

/** Decoded form of {@link PendingDownload}. */
export type PendingDownload = typeof PendingDownload.Type;

/** The automatic features, each off until it is turned on in the settings. */
export const Features = Schema.Struct({
  streams: Schema.Boolean,
  downloads: Schema.Boolean,
  bypassKey: Schema.Literals(BYPASS_KEYS),
  onlyWithKey: Schema.Boolean,
  button: Schema.Boolean,
  smallButton: Schema.Boolean,
  buttonAlways: Schema.Boolean,
  closeWhenDone: Schema.Boolean,
  notify: Schema.Boolean,
}) satisfies Schema.Schema<FeaturesModel>;
