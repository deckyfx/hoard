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
