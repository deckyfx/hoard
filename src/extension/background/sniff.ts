/**
 * Finding streams: reads the head of what each tab loads, never its body, and
 * notes the addresses worth offering in session storage, which Chrome keeps in
 * memory. Runs only while "Find streams" is on and the pause switch is not.
 */
import { forgetStreams, streamsOf } from "../shared/handoffWindow.ts";
import { FEATURES_KEY, PAUSED_KEY, streamsKey, tabOf } from "../shared/keys.ts";
import type { PageMessage } from "../shared/pageMessages.ts";
import {
  addFound,
  badgeText,
  classify,
  type FoundStream,
  movedTo,
  type NotedStream,
  pageOf,
  subtitleFormat,
} from "../shared/streams.ts";

/** Tints the number on the toolbar icon as the brand. */
const BADGE = { background: "#047857", text: "#ffffff" } as const;

/** One write at a time, so two answers cannot overwrite each other's. */
let writes: Promise<void> = Promise.resolve();

const enqueue = (write: () => Promise<void>): void => {
  // A tab closed meanwhile rejects; the next write goes on.
  writes = writes.then(write).catch(() => undefined);
};

/** Whether streams may be caught now. */
const isOn = async (): Promise<boolean> => {
  const items = await chrome.storage.local.get([FEATURES_KEY, PAUSED_KEY]);
  const features = items[FEATURES_KEY] as { readonly streams?: unknown } | undefined;
  return features?.streams === true && items[PAUSED_KEY] !== true;
};

const show = async (tabId: number, found: ReadonlyArray<FoundStream>): Promise<void> => {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE.background });
  await chrome.action.setBadgeTextColor({ tabId, color: BADGE.text });
  await chrome.action.setBadgeText({ tabId, text: badgeText(found) });
};

const keep = async (tabId: number, found: ReadonlyArray<NotedStream>): Promise<void> => {
  await chrome.storage.session.set({ [streamsKey(tabId)]: found });
  await show(tabId, found);
};

const note = async (tabId: number, next: FoundStream, at: number): Promise<void> => {
  if (!(await isOn())) return;
  const found = await streamsOf(tabId);
  const { url = "" } = await chrome.tabs.get(tabId);
  const more = addFound(found, { ...next, page: pageOf(url), at });
  if (more !== found) await keep(tabId, more);
};

const forget = async (tabId: number): Promise<void> => {
  await chrome.storage.session.remove(streamsKey(tabId));
};

/** Forgets what a frame loaded, such as an embedded player that moved on to another video. */
const forgetFrame = async (tabId: number, frameId: number): Promise<void> => {
  const found = await streamsOf(tabId);
  const left = found.filter((one) => one.frameId !== frameId);
  if (left.length < found.length) await keep(tabId, left);
};

/** The tab's address changed, with a new page or, as many players do for the next video, without. */
const onUpdated = (tabId: number, { url }: chrome.tabs.OnUpdatedInfo): void => {
  if (url === undefined) return;
  const now = Date.now();
  enqueue(async () => {
    const found = await streamsOf(tabId);
    const left = movedTo(found, pageOf(url), now);
    if (left !== found) await keep(tabId, left);
  });
};

/** Forgets every tab's: once nothing is caught, new pages would not clear them. */
const forgetAll = async (): Promise<void> => {
  const tabs = Object.keys(await chrome.storage.session.get())
    .map(tabOf)
    .filter((tabId) => tabId !== null);
  for (const tabId of tabs) {
    await forget(tabId);
    // The tab may be gone already.
    await chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
  }
};

const headerOf = (
  headers: ReadonlyArray<chrome.webRequest.HttpHeader> | undefined,
  name: string,
): string | undefined => headers?.find((header) => header.name.toLowerCase() === name)?.value;

const onHeaders = (details: chrome.webRequest.OnHeadersReceivedDetails): undefined => {
  const { tabId, url, frameId, documentId, statusCode, type, initiator } = details;
  if (tabId < 0) return;
  if (type === "main_frame" || type === "sub_frame") {
    // A new document makes the old list stale; a redirect, no content or a file is none.
    const file = /^\s*attachment/i.test(
      headerOf(details.responseHeaders, "content-disposition") ?? "",
    );
    if (statusCode !== 204 && !(statusCode >= 300 && statusCode < 400) && !file) {
      enqueue(() => (type === "main_frame" ? forgetStreams(tabId) : forgetFrame(tabId, frameId)));
    }
    return;
  }
  if (statusCode < 200 || statusCode >= 300) return;
  const contentType = headerOf(details.responseHeaders, "content-type");
  const kind = classify(url, contentType);
  if (kind === null) return;
  const origin = initiator === undefined || initiator === "null" ? null : initiator;
  const format = kind === "subtitle" ? { format: subtitleFormat(url, contentType) } : {};
  const now = Date.now();
  enqueue(() => note(tabId, { url, kind, frameId, documentId, origin, ...format }, now));
};

const listen = (): void => {
  if (chrome.webRequest.onHeadersReceived.hasListener(onHeaders)) return;
  chrome.webRequest.onHeadersReceived.addListener(
    onHeaders,
    {
      urls: ["http://*/*", "https://*/*"],
      types: ["main_frame", "sub_frame", "xmlhttprequest", "media", "other"],
    },
    ["responseHeaders"],
  );
  chrome.tabs.onUpdated.addListener(onUpdated);
};

/** Listens only while there is something to catch, so Chrome lets the worker sleep otherwise. */
const follow = async (): Promise<void> => {
  if (await isOn()) return listen();
  chrome.webRequest.onHeadersReceived.removeListener(onHeaders);
  chrome.tabs.onUpdated.removeListener(onUpdated);
  enqueue(forgetAll);
};

/**
 * Starts finding streams. Call it as the worker starts: Chrome hands the
 * answer that woke it only to a listener added at once, before the settings are read.
 */
export const findStreams = (): void => {
  listen();
  void follow();
  chrome.storage.local.onChanged.addListener((changes) => {
    if (FEATURES_KEY in changes || PAUSED_KEY in changes) void follow();
  });
  chrome.runtime.onMessage.addListener((message: PageMessage, sender, answer) => {
    // The extension's own pages only: a script in a page has a tab and a web address.
    if (!("clearStreams" in message) || sender.origin !== location.origin) return false;
    enqueue(() =>
      forgetStreams(message.clearStreams).then(
        () => answer(true),
        () => answer(false),
      ),
    );
    return true;
  });
  chrome.tabs.onRemoved.addListener((tabId) => enqueue(() => forget(tabId)));
};
