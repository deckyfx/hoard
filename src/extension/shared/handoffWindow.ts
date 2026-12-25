/**
 * Handing a download to the download window: what Chrome says about the tab,
 * and the window itself. Plain `chrome.*` calls, shared by the service worker
 * and the popup, so the worker stays small.
 */
import { pendingKey, streamsKey } from "./keys.ts";
import type { PartitionKey, PendingDownload } from "./Settings.ts";
import type { NotedStream } from "./streams.ts";

/** Opens the download window, always outside the page. */
export const openWindow = (query: string) =>
  chrome.windows.create({
    url: chrome.runtime.getURL(`download/index.html${query}`),
    type: "popup",
    width: 560,
    height: 720,
  });

/** The cookie store of a tab, which differs in incognito windows. */
export const storeOf = async (tabId: number | undefined): Promise<string | null> => {
  if (tabId === undefined) return null;
  const stores = await chrome.cookies.getAllCookieStores();
  return stores.find((store) => store.tabIds.includes(tabId))?.id ?? null;
};

/**
 * Chrome's own answer for which cookie partition a frame is in, so nobody has
 * to guess it from addresses. Chrome 132 and newer; `null` otherwise.
 */
export const partitionOf = async (
  tabId: number | undefined,
  frameId: number | undefined,
): Promise<PartitionKey | null> => {
  if (tabId === undefined || typeof chrome.cookies.getPartitionKey !== "function") return null;
  try {
    const { partitionKey } = await chrome.cookies.getPartitionKey({ tabId, frameId });
    return partitionKey;
  } catch {
    return null;
  }
};

/** The streams and subtitles a tab loaded, as the worker noted them. */
export const streamsOf = async (tabId: number): Promise<ReadonlyArray<NotedStream>> => {
  const key = streamsKey(tabId);
  const items = await chrome.storage.session.get<Record<string, ReadonlyArray<NotedStream>>>(key);
  return items[key] ?? [];
};

/** Keeps the download until it is confirmed, and opens the window that confirms it. */
export const confirmInWindow = async (pending: PendingDownload): Promise<void> => {
  const id = crypto.randomUUID();
  await chrome.storage.session.set({ [pendingKey(id)]: pending });
  await openWindow(`?pending=${id}`);
};

/** Forgets a tab's streams, and the number on its icon. */
export const forgetStreams = async (tabId: number): Promise<void> => {
  await chrome.storage.session.remove(streamsKey(tabId));
  await chrome.action.setBadgeText({ tabId, text: "" });
};
