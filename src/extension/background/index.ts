/**
 * Service worker: the context menu and opening the download window. The
 * toolbar button opens its popup (`action.default_popup`) by itself.
 *
 * Both menu items are sent by hand, so neither looks at the popup's pause
 * switch: it pauses only what Hoard would catch on its own, streams and downloads.
 */
import { confirmInWindow, framesOf, partitionOf, storeOf } from "../shared/handoffWindow.ts";
import { handoffFrom, pageHandoffFrom } from "./handoff.ts";
import { keepContentScripts } from "./contentScripts.ts";
import { answerNotifications } from "./notices.ts";
import { findStreams } from "./sniff.ts";
import { takeOverDownloads } from "./takeover.ts";
import { answerVideoButton } from "./videoButton.ts";

const MENU_ID = "download-with-hoard";
const PAGE_MENU_ID = "send-page-to-hoard";

findStreams();
takeOverDownloads();
keepContentScripts();
answerVideoButton();
answerNotifications();

// The scripts in pages ask the worker for what they need: the key in storage is not theirs to read.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

chrome.runtime.onInstalled.addListener(({ reason }) => {
  // Menu items outlive the worker, so they are made once per install or update.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Download with Hoard",
      contexts: ["link", "image", "video", "audio"],
    });
    chrome.contextMenus.create({
      id: PAGE_MENU_ID,
      title: "Send page to Hoard",
      contexts: ["page", "frame"],
    });
  });
  if (reason === "install") void chrome.runtime.openOptionsPage();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID && info.menuItemId !== PAGE_MENU_ID) return;
  // These lookups start before anything is awaited, so the frame has had the
  // least time to move to another site. `OnClickData` has no document id.
  const [storeId, partitionKey, frames] = await Promise.all([
    storeOf(tab?.id),
    partitionOf(tab?.id, info.frameId),
    info.menuItemId === PAGE_MENU_ID ? framesOf(tab?.id) : [],
  ]);
  const pending =
    info.menuItemId === MENU_ID
      ? handoffFrom(info, storeId, partitionKey)
      : pageHandoffFrom(info, storeId, partitionKey, { title: tab?.title ?? "", frames });
  if (pending === null) return;
  await confirmInWindow(pending);
});
