/** The button on videos: whether a page shows one, and what a press opens in the download window. */
import { DEFAULT_CAPTURE_RULES, onSite } from "../../domain/captureMatch.ts";
import { grantedFeatures } from "../shared/grants.ts";
import {
  confirmInWindow,
  framesOf,
  partitionOf,
  storeOf,
  streamHandoff,
  streamsOf,
} from "../shared/handoffWindow.ts";
import { FEATURES_KEY, RULES_KEY } from "../shared/keys.ts";
import type { ButtonLook, PageMessage } from "../shared/pageMessages.ts";
import { ALL_SITES, isDownloadable } from "../shared/url.ts";
import { videoTarget } from "../shared/videoTarget.ts";
import { type Stored } from "./stored.ts";

/** `null` for no button: turned off, or the page or the video's own frame is on a site left alone. */
const lookFor = async ({ tab, url }: chrome.runtime.MessageSender): Promise<ButtonLook | null> => {
  const items = await chrome.storage.local.get<Stored>([FEATURES_KEY, RULES_KEY]);
  const features = await grantedFeatures(items[FEATURES_KEY]);
  const { neverSites } = items[RULES_KEY] ?? DEFAULT_CAPTURE_RULES;
  return features.button && ![tab?.url, url].some((one) => onSite(neverSites, one ?? ""))
    ? { small: features.smallButton, always: features.buttonAlways }
    : null;
};

const press = async (src: string, sender: chrome.runtime.MessageSender): Promise<void> => {
  const { tab, frameId = 0, documentId, url: frameUrl = "" } = sender;
  // Asked again: the button may be there from before it was turned off.
  if (tab?.id === undefined || (await lookFor(sender)) === null) return;
  const pageUrl = tab.url ?? "";
  const { [RULES_KEY]: rules = DEFAULT_CAPTURE_RULES } =
    await chrome.storage.local.get<Stored>(RULES_KEY);
  const found = await streamsOf(tab.id);
  const target = videoTarget({ src, frameId, frameUrl, pageUrl }, rules, found);
  if (target.kind === "stream") {
    return confirmInWindow(await streamHandoff(tab, target.stream, found));
  }
  if (!isDownloadable(target.url)) return;
  const [storeId, frames, partitionKey] = await Promise.all([
    storeOf(tab.id),
    target.kind === "page" ? framesOf(tab.id) : [],
    // Once the frame shows another document, the site's ordinary cookies alone are sent.
    partitionOf(tab.id, frameId, documentId),
  ]);
  await confirmInWindow({
    ...target,
    pageUrl,
    frameUrl: frameId === 0 ? null : frameUrl,
    storeId,
    partitionKey,
    ...(target.kind === "page" ? { title: tab.title ?? "", frames } : {}),
  });
};

/** Tells the pages to ask for the {@link ButtonLook} again. */
const tellPages = async (): Promise<void> => {
  for (const { id } of await chrome.tabs.query({ url: [...ALL_SITES], discarded: false })) {
    // Pages without the script do not answer.
    if (id !== undefined) chrome.tabs.sendMessage(id, { changed: true }).catch(() => undefined);
  }
};

/** Answers the button's script. Sent by hand, so the pause switch does not matter here. */
export const answerVideoButton = (): void => {
  chrome.runtime.onMessage.addListener((message: PageMessage, sender, answer) => {
    if ("look" in message) {
      void lookFor(sender).then(answer, () => answer(null));
      // The answer comes later.
      return true;
    }
    if ("download" in message) void press(message.download.src, sender);
    return false;
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (FEATURES_KEY in changes || RULES_KEY in changes) void tellPages();
  });
};
