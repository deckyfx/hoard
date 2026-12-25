/** Storage keys. No imports, so the service worker stays small. */

/** `chrome.storage.local` key of the settings. */
export const SETTINGS_KEY = "settings";

/**
 * `chrome.storage.local` key of the pause switch: `true` while Hoard catches
 * nothing on its own, so another download manager is not interfered with.
 */
export const PAUSED_KEY = "paused";

/** `chrome.storage.session` key of one pending download. */
export const pendingKey = (id: string): string => `pending:${id}`;

/** `chrome.storage.local` key of the automatic features that are turned on. */
export const FEATURES_KEY = "features";

/** `chrome.storage.local` key of the capture rules, as last saved or synced. */
export const RULES_KEY = "captureRules";

/** `chrome.storage.session` key of the streams a tab loaded. */
export const streamsKey = (tabId: number): string => `streams:${tabId}`;

/** The tab a {@link streamsKey} is of, or `null` for any other key. */
export const tabOf = (key: string): number | null => {
  const id = /^streams:(\d+)$/.exec(key)?.[1];
  return id === undefined ? null : Number(id);
};
