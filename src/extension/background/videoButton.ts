/** The button on videos: whether a page shows one, and what a press opens in the download window. */
import { DEFAULT_CAPTURE_RULES, onSite } from "../../domain/captureMatch.ts";
import { NO_FEATURES } from "../shared/featureModel.ts";
import { confirmInWindow, partitionOf, storeOf, streamsOf } from "../shared/handoffWindow.ts";
import { FEATURES_KEY, RULES_KEY } from "../shared/keys.ts";
import type { ButtonLook, PageMessage } from "../shared/pageMessages.ts";
import { offer } from "../shared/streams.ts";
import { isDownloadable } from "../shared/url.ts";
import { videoTarget } from "../shared/videoTarget.ts";
import { type Stored } from "./stored.ts";

const lookFor = async (pageUrl: string): Promise<ButtonLook | null> => {
  const items = await chrome.storage.local.get<Stored>([FEATURES_KEY, RULES_KEY]);
  const features = { ...NO_FEATURES, ...items[FEATURES_KEY] };
  const { neverSites } = items[RULES_KEY] ?? DEFAULT_CAPTURE_RULES;
  return features.button && !onSite(neverSites, pageUrl)
    ? { small: features.smallButton, always: features.buttonAlways }
    : null;
};

const press = async (
  src: string,
  { tab, frameId = 0, url: frameUrl = "" }: chrome.runtime.MessageSender,
): Promise<void> => {
  if (tab?.id === undefined) return;
  const pageUrl = tab.url ?? "";
  const { [RULES_KEY]: rules = DEFAULT_CAPTURE_RULES } =
    await chrome.storage.local.get<Stored>(RULES_KEY);
  const [found, storeId, partitionKey] = await Promise.all([
    streamsOf(tab.id),
    storeOf(tab.id),
    partitionOf(tab.id, frameId),
  ]);
  const target = videoTarget({ src, frameId, frameUrl, pageUrl }, rules, found);
  const from = { pageUrl, frameUrl: frameId === 0 ? null : frameUrl, storeId, partitionKey };
  if (target.kind !== "stream") {
    if (isDownloadable(target.url)) await confirmInWindow({ ...from, ...target });
    return;
  }
  const { stream } = target;
  await confirmInWindow({
    ...from,
    kind: "stream",
    url: stream.url,
    frameUrl: stream.origin,
    partitionKey:
      stream.frameId === frameId ? partitionKey : await partitionOf(tab.id, stream.frameId),
    title: tab.title ?? "",
    subtitles: offer(found).subtitles.map(({ url }) => url),
  });
};

/** Answers the button's script. Sent by hand, so the pause switch does not matter here. */
export const answerVideoButton = (): void => {
  chrome.runtime.onMessage.addListener((message: PageMessage, sender, answer) => {
    if ("look" in message) {
      void lookFor(sender.tab?.url ?? "").then(answer, () => answer(null));
      // The answer comes later.
      return true;
    }
    if ("download" in message) void press(message.download.src, sender);
    return false;
  });
};
