/** Service worker: context menu, toolbar button and opening the window. */
import { pendingKey } from "../shared/keys.ts";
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

chrome.runtime.onInstalled.addListener(({ reason }) => {
  // Menu items outlive the worker, so they are made once per install or update.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Download with Hoard",
      contexts: ["link", "image", "video", "audio"],
    });
  });
  if (reason === "install") void chrome.runtime.openOptionsPage();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  const pending = handoffFrom(info, await storeOf(tab?.id));
  if (pending === null) return;
  const id = crypto.randomUUID();
  await chrome.storage.session.set({ [pendingKey(id)]: pending });
  await openWindow(`?pending=${id}`);
});

chrome.action.onClicked.addListener(() => void openWindow(""));
