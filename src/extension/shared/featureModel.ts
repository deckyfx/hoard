/** The automatic features as plain types, for the service worker, which has no use for a Schema. */

/** Keys that can be held while clicking, or none. */
export const BYPASS_KEYS = ["none", "alt", "ctrl", "shift", "meta"] as const;

/** One of {@link BYPASS_KEYS}. */
export type BypassKey = (typeof BYPASS_KEYS)[number];

/** What this browser catches by itself. Each switch is off until it is turned on. */
export interface Features {
  /** Find the streams and subtitles a page loads. */
  readonly streams: boolean;
  /** Take over the downloads the capture rules catch. */
  readonly downloads: boolean;
  /** Held while clicking, it leaves the download to the browser. */
  readonly bypassKey: BypassKey;
  /** The other way round: only a click with the key held is taken over. */
  readonly onlyWithKey: boolean;
}

/** As on first use. */
export const NO_FEATURES: Features = {
  streams: false,
  downloads: false,
  bypassKey: "alt",
  onlyWithKey: false,
};

/** Whether any feature that is on works on every page, and so needs access to all sites. */
export const needsSites = ({ streams, downloads }: Features): boolean => streams || downloads;
