/**
 * Handing a download to the download window: what Chrome says about the tab,
 * and the window itself. Plain `chrome.*` calls, shared by the service worker
 * and the popup, so the worker stays small.
 */
import { pendingKey, streamsKey } from "./keys.ts";
import type { PageFrame, PartitionKey, PendingDownload } from "./Settings.ts";
import { type FoundStream, type NotedStream, offer } from "./streams.ts";
import { isDownloadable } from "./url.ts";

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
  /** The document meant, when the frame may show another by now: then the answer is `null`. */
  documentId?: string,
): Promise<PartitionKey | null> => {
  if (tabId === undefined || typeof chrome.cookies.getPartitionKey !== "function") return null;
  try {
    const { partitionKey } = await chrome.cookies.getPartitionKey({
      tabId,
      frameId,
      ...(documentId === undefined ? {} : { documentId }),
    });
    return partitionKey;
  } catch {
    return null;
  }
};

/** Frames noted of one page; one with more is all advertisements. */
const MAX_FRAMES = 40;

/**
 * The frames in a page, for finding a player in it. Chrome
 * lets the click read the page itself, and with access to all sites the frames
 * in its frames too. A frame it cannot read is known by its address alone, so
 * its cookie partition is not. None when Chrome keeps extensions out of the page.
 */
export const framesOf = async (tabId: number | undefined): Promise<ReadonlyArray<PageFrame>> => {
  if (tabId === undefined) return [];
  try {
    const found = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      // Runs in the page, so it can use nothing from this file.
      func: () => [
        location.href,
        ...[...document.querySelectorAll("iframe")].map((frame) => frame.src),
      ],
      // Else it waits for frames that never finish loading.
      injectImmediately: true,
    });
    // Those Chrome read first: for them it can tell the partition.
    const read = new Map(
      found.flatMap((frame) => {
        const url = frame.result?.[0];
        return url === undefined ? [] : [[url, frame] as const];
      }),
    );
    const named = found.flatMap(({ result }) => result?.slice(1) ?? []);
    const addresses = [...new Set([...read.keys(), ...named])].filter(isDownloadable);
    return await Promise.all(
      addresses.slice(0, MAX_FRAMES).map(async (url) => {
        const frame = read.get(url);
        return {
          url,
          partitionKey: frame ? await partitionOf(tabId, frame.frameId, frame.documentId) : null,
        };
      }),
    );
  } catch {
    return [];
  }
};

/** The streams and subtitles a tab loaded, as the worker noted them. */
export const streamsOf = async (tabId: number): Promise<ReadonlyArray<NotedStream>> => {
  const key = streamsKey(tabId);
  const items = await chrome.storage.session.get<Record<string, ReadonlyArray<NotedStream>>>(key);
  return items[key] ?? [];
};

/**
 * A stream and the subtitles to offer beside it, each with the cookie
 * partition of the document that loaded it, and none once that is gone.
 */
export const streamHandoff = async (
  tab: chrome.tabs.Tab,
  stream: FoundStream,
  found: ReadonlyArray<FoundStream>,
): Promise<PendingDownload> => {
  // A subtitle several frames asked for goes with the stream's own frame.
  const own = (one: FoundStream) => Number(one.frameId === stream.frameId);
  const nearest = found.toSorted((a, b) => own(b) - own(a));
  const partition = (one: FoundStream) => partitionOf(tab.id, one.frameId, one.documentId);
  const [storeId, partitionKey, subtitles] = await Promise.all([
    storeOf(tab.id),
    partition(stream),
    Promise.all(
      offer(nearest).subtitles.map(async (one) => ({
        url: one.url,
        format: one.format ?? "vtt",
        frameUrl: one.origin,
        partitionKey: await partition(one),
      })),
    ),
  ]);
  return {
    kind: "stream",
    url: stream.url,
    pageUrl: tab.url ?? "",
    frameUrl: stream.origin,
    storeId,
    partitionKey,
    title: tab.title ?? "",
    subtitles,
  };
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
