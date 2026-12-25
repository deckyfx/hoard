/**
 * Taking over Chrome's downloads: as Chrome settles on a file's name, one the
 * rules catch is cancelled there and opens in the download window, which can
 * give it back. Runs only while "Capture downloads" is on.
 */
import type { CaptureRules } from "../../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { confirmInWindow } from "../shared/handoffWindow.ts";
import { FEATURES_KEY, PAUSED_KEY, RULES_KEY, SETTINGS_KEY } from "../shared/keys.ts";
import { type Features, NO_FEATURES } from "../shared/featureModel.ts";
import { type ChromeDownload, type LastClick, takenOver } from "../shared/takeover.ts";

/** What the extension's own pages wrote, checked by them as they did. */
interface Stored {
  readonly [FEATURES_KEY]?: Partial<Features>;
  readonly [PAUSED_KEY]?: boolean;
  readonly [RULES_KEY]?: CaptureRules;
  readonly [SETTINGS_KEY]?: { readonly server: string };
}

const stored = (): Promise<Stored> =>
  chrome.storage.local.get<Stored>([FEATURES_KEY, PAUSED_KEY, RULES_KEY, SETTINGS_KEY]);

const featuresIn = (items: Stored): Features => ({ ...NO_FEATURES, ...items[FEATURES_KEY] });

/** How many addresses {@link notGet} holds. */
const REMEMBERED = 50;

/** Addresses that answered something other than a GET, the oldest first. */
const notGet = new Set<string>();

/** The last click with a key held, or after one, that a page reported. */
let click: LastClick | null = null;

/** Notes answers to forms: Chrome does not say how a download was asked for. */
const onHeaders = ({ url, method }: chrome.webRequest.OnHeadersReceivedDetails): undefined => {
  notGet.delete(url);
  if (method === "GET") return;
  notGet.add(url);
  for (const oldest of notGet) {
    if (notGet.size <= REMEMBERED) break;
    notGet.delete(oldest);
  }
};

/** Hands the download over, once Chrome has let go of it. `false` when Chrome keeps it. */
const takeOver = async (item: ChromeDownload & { id: number; incognito: boolean }) => {
  const items = await stored();
  const server = items[SETTINGS_KEY]?.server;
  if (items[PAUSED_KEY] === true || server === undefined) return false;
  const url = takenOver(item, {
    features: featuresIn(items),
    rules: items[RULES_KEY] ?? DEFAULT_CAPTURE_RULES,
    server,
    notGet,
    click,
    now: Date.now(),
  });
  if (url === null) return false;
  // The window first: should it not open, Chrome still has the download.
  await confirmInWindow({
    kind: "link",
    url,
    pageUrl: item.referrer,
    frameUrl: null,
    // Chrome names its two cookie stores so.
    storeId: item.incognito ? "1" : "0",
    partitionKey: null,
    title: item.filename.split(/[/\\]/).pop() ?? "",
    caught: true,
  });
  await chrome.downloads.cancel(item.id);
  await chrome.downloads.erase({ id: item.id });
  return true;
};

const onName = (item: chrome.downloads.DownloadItem, suggest: () => void): true => {
  // Whatever happens, Chrome waits for an answer.
  void takeOver(item)
    .catch(() => false)
    .finally(() => suggest());
  return true;
};

/** `chrome.downloads`, which is there only once the user allowed it. */
const downloads = (): typeof chrome.downloads | undefined =>
  (chrome as { readonly downloads?: typeof chrome.downloads }).downloads;

const listen = (): void => {
  const api = downloads();
  if (api !== undefined && !api.onDeterminingFilename.hasListener(onName)) {
    api.onDeterminingFilename.addListener(onName);
  }
  if (!chrome.webRequest.onHeadersReceived.hasListener(onHeaders)) {
    chrome.webRequest.onHeadersReceived.addListener(onHeaders, {
      urls: ["http://*/*", "https://*/*"],
      types: ["main_frame", "sub_frame"],
    });
  }
};

/** Listens only while there is something to take over. */
const follow = async (): Promise<void> => {
  if (featuresIn(await stored()).downloads) return listen();
  downloads()?.onDeterminingFilename.removeListener(onName);
  chrome.webRequest.onHeadersReceived.removeListener(onHeaders);
};

/** Starts taking over downloads. Call it as the worker starts, as `findStreams`. */
export const takeOverDownloads = (): void => {
  listen();
  void follow();
  chrome.storage.local.onChanged.addListener((changes) => {
    if (FEATURES_KEY in changes) void follow();
  });
  chrome.runtime.onMessage.addListener((message: { readonly clicked?: ReadonlyArray<string> }) => {
    if (Array.isArray(message.clicked)) click = { keys: message.clicked, at: Date.now() };
  });
};
