/** Which of the browser's downloads Hoard takes over. Pure, for the service worker. */
import { type BrowserDownload, isCaught } from "../../domain/captureMatch.ts";
import type { CaptureRules } from "../../domain/Capture.ts";
import type { Features } from "./featureModel.ts";

/** The last click a page reported: the keys held, and when. */
export interface LastClick {
  readonly keys: ReadonlyArray<string>;
  readonly at: number;
}

/** How long after a click a download still counts as started by it. */
export const CLICK_COUNTS_MS = 10_000;

/** What {@link takenOver} weighs. */
export interface TakeoverContext {
  readonly features: Features;
  readonly rules: CaptureRules;
  /** The saved server's address. */
  readonly server: string;
  /** Addresses just answered to something other than a plain GET, such as a form. */
  readonly notGet: ReadonlySet<string>;
  readonly click: LastClick | null;
  readonly now: number;
}

/** A download as Chrome holds it, while it settles on a name. */
export interface ChromeDownload {
  /** As it was asked for. */
  readonly url: string;
  /** After redirects. */
  readonly finalUrl: string;
  readonly referrer: string;
  readonly filename: string;
  readonly mime: string;
  /** Unknown when it is not above 0. */
  readonly totalBytes: number;
  /** The extension that started it. */
  readonly byExtensionId?: string | undefined;
}

const isWeb = (url: string): boolean => /^https?:\/\//i.test(url);

const originOf = (url: string): string | null => URL.parse(url)?.origin ?? null;

/**
 * The address Hoard should download instead of Chrome, or `null` when Chrome
 * keeps the download.
 *
 * The address asked for is preferred to the one after redirects, which often
 * works only for a while. Hoard asks with a GET, so an answer to a form stays
 * with Chrome, unless the form led on to a plain address.
 */
export const takenOver = (item: ChromeDownload, context: TakeoverContext): string | null => {
  const { features, rules, server, notGet, click, now } = context;
  if (!features.downloads || item.byExtensionId !== undefined) return null;
  const finalUrl = item.finalUrl === "" ? item.url : item.finalUrl;
  if (!isWeb(item.url) || !isWeb(finalUrl)) return null;
  // A finished file saved from Hoard's own dashboard.
  const own = originOf(server);
  if (originOf(finalUrl) === own || originOf(item.url) === own) return null;

  if (features.bypassKey !== "none") {
    const held =
      click !== null && now - click.at < CLICK_COUNTS_MS && click.keys.includes(features.bypassKey);
    if (held !== features.onlyWithKey) return null;
  }

  const url = notGet.has(item.url) ? finalUrl : item.url;
  if (notGet.has(url)) return null;
  const download: BrowserDownload = {
    url: finalUrl,
    pageUrl: item.referrer,
    fileName: item.filename,
    mimeType: item.mime,
    sizeBytes: item.totalBytes > 0 ? item.totalBytes : null,
  };
  return isCaught(rules, download) ? url : null;
};
