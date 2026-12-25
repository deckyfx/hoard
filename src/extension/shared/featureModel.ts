/** This browser's own choices, mostly its automatic features, as plain types, for the service worker, which has no use for a Schema. */

/** Keys that can be held while clicking, or none. */
export const BYPASS_KEYS = ["none", "alt", "ctrl", "shift", "meta"] as const;

/** One of {@link BYPASS_KEYS}. */
export type BypassKey = (typeof BYPASS_KEYS)[number];

/** What this browser does by itself. Each feature is off until it is turned on. */
export interface Features {
  /** Find the streams and subtitles a page loads. */
  readonly streams: boolean;
  /** Take over the downloads the capture rules catch. */
  readonly downloads: boolean;
  /** Held while clicking, it leaves the download to the browser. */
  readonly bypassKey: BypassKey;
  /** The other way round: only a click with the key held is taken over. */
  readonly onlyWithKey: boolean;
  /** Put a download button on the videos of every page. */
  readonly button: boolean;
  /** Only its round icon. */
  readonly smallButton: boolean;
  /** Seen all the time; otherwise only with the pointer over the video. */
  readonly buttonAlways: boolean;
  /** Close a download's window shortly after it finished well. */
  readonly closeWhenDone: boolean;
  /** Say so with a notification when a download whose window is open finishes or fails. */
  readonly notify: boolean;
}

/** As on first use. */
export const NO_FEATURES: Features = {
  streams: false,
  downloads: false,
  bypassKey: "alt",
  onlyWithKey: false,
  button: false,
  smallButton: false,
  buttonAlways: true,
  closeWhenDone: false,
  notify: false,
};

/** Whether any feature that is on works on every page, and so needs access to all sites. */
export const needsSites = ({ streams, downloads, button }: Features): boolean =>
  streams || downloads || button;
