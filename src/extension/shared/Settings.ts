import { Schema } from "effect";

/**
 * Where the server is and the key to use it. The key is redacted so it never
 * shows up in message logs, devtools or errors.
 */
export const Settings = Schema.Struct({
  server: Schema.String,
  apiKey: Schema.Redacted(Schema.String),
});

/** Decoded form of {@link Settings}. */
export type Settings = typeof Settings.Type;

/** A download waiting to be confirmed. It never holds cookies. */
export const PendingDownload = Schema.Struct({
  url: Schema.String,
  /** The top-level page the click happened on. */
  pageUrl: Schema.String,
  /** The frame the link is in, when it is not the page itself. */
  frameUrl: Schema.NullOr(Schema.String),
  /** Cookie store of the tab, which differs in incognito windows. */
  storeId: Schema.NullOr(Schema.String),
});

/** Decoded form of {@link PendingDownload}. */
export type PendingDownload = typeof PendingDownload.Type;
