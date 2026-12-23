/**
 * Service worker: the context menu and opening the download window. The
 * toolbar button opens its popup (`action.default_popup`) by itself.
 */
import { PAUSED_KEY, pendingKey } from "../shared/keys.ts";
import type { PartitionKey } from "../shared/Settings.ts";
import { handoffFrom } from "./handoff.ts";

const MENU_ID = "download-with-hoard";

/** Opens the download window, always outside the page. */
const openWindow = (query: string) =>
  chrome.windows.create({
    url: chrome.runtime.getURL(`download/index.html${query}`),
    type: "popup",
    width: 560,
    height: 600,
  });

/** The cookie store of a tab, which differs in incognito windows. */
const storeOf = async (tabId: number | undefined): Promise<string | null> => {
  if (tabId === undefined) return null;
  const stores = await chrome.cookies.getAllCookieStores();
  return stores.find((store) => store.tabIds.includes(tabId))?.id ?? null;
};

/**
 * Chrome's own answer for which cookie partition the clicked frame is in, so
 * nobody has to guess it from addresses. Chrome 132 and newer; `null` otherwise.
 */
const partitionOf = async (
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

/** The popup's pause switch; unreadable storage counts as on, the default. */
const isPaused = async (): Promise<boolean> => {
  try {
    const items = await chrome.storage.local.get(PAUSED_KEY);
    return items[PAUSED_KEY] === true;
  } catch {
    return false;
  }
};

/**
 * Shows the pause in the browser: the menu item hides, so another download
 * extension has the page to itself, and the toolbar icon says "off".
 */
const showPaused = (paused: boolean) => {
  chrome.contextMenus.update(MENU_ID, { visible: !paused }, () => {
    // The item is made on install; until then there is nothing to update.
    void chrome.runtime.lastError;
  });
  void chrome.action.setBadgeBackgroundColor({ color: "#475569" });
  void chrome.action.setBadgeText({ text: paused ? "off" : "" });
};

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const paused = await isPaused();
  // Menu items outlive the worker, so they are made once per install or update.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Download with Hoard",
      contexts: ["link", "image", "video", "audio"],
      visible: !paused,
    });
  });
  showPaused(paused);
  if (reason === "install") void chrome.runtime.openOptionsPage();
});

// The badge does not outlive the browser, so it is set again at each start.
chrome.runtime.onStartup.addListener(async () => showPaused(await isPaused()));

chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes[PAUSED_KEY];
  if (area === "local" && change !== undefined) showPaused(change.newValue === true);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  // Both lookups start before anything is awaited, so the frame has had the
  // least time to move to another site. `OnClickData` has no document id.
  const [storeId, partitionKey, paused] = await Promise.all([
    storeOf(tab?.id),
    partitionOf(tab?.id, info.frameId),
    isPaused(),
  ]);
  // A click on a menu opened just before the pause.
  if (paused) return;
  const pending = handoffFrom(info, storeId, partitionKey);
  if (pending === null) return;
  const id = crypto.randomUUID();
  await chrome.storage.session.set({ [pendingKey(id)]: pending });
  await openWindow(`?pending=${id}`);
});
