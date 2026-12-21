import { Schema } from "effect";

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

/** A download waiting to be confirmed. It never holds cookies. */
export const PendingDownload = Schema.Struct({
  url: Schema.String,
  /** The top-level page the click happened on. */
  pageUrl: Schema.String,
  /** The frame the link is in, when it is not the page itself. */
  frameUrl: Schema.NullOr(Schema.String),
  /** Cookie store of the tab, which differs in incognito windows. */
  storeId: Schema.NullOr(Schema.String),
  /**
   * The partition of the frame that was clicked, as Chrome reports it (Chrome
   * 132 and newer). `null` when Chrome can't say, and then no partitioned
   * cookie is sent.
   */
  partitionKey: Schema.NullOr(PartitionKey),
});

/** Decoded form of {@link PendingDownload}. */
export type PendingDownload = typeof PendingDownload.Type;
