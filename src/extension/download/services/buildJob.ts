import type { Cookie, CreateJob, Engine, Media } from "../../../domain/Job.ts";
import type { ResolveRequest } from "../../../domain/Resolve.ts";
import type { PendingDownload } from "../../shared/Settings.ts";
import { cleanText, isDownloadable, MAX_LINE, parseTags, referrerFor } from "../../shared/url.ts";

/** What the user confirmed. */
export interface Confirmed {
  readonly fileName: string;
  /** Comma separated. */
  readonly tags: string;
}

/**
 * Puts together the job to send. A fragment is never part of a request, so it
 * is left out of the address.
 */
export const buildJob = (
  pending: PendingDownload,
  { fileName, tags }: Confirmed,
  cookies: ReadonlyArray<Cookie>,
  userAgent: string,
): CreateJob => {
  const url = new URL(pending.url);
  url.hash = "";
  // A frame without a web address, such as `about:blank`, refers as its page.
  const document =
    pending.frameUrl !== null && isDownloadable(pending.frameUrl)
      ? pending.frameUrl
      : pending.pageUrl;
  const referer = referrerFor(document, url.href);
  const name = cleanText(fileName).trim();
  return {
    url: url.href,
    tags: parseTags(tags),
    cookies,
    userAgent: cleanText(userAgent).slice(0, MAX_LINE),
    ...(name === "" ? {} : { fileName: name }),
    ...(referer === undefined ? {} : { referer }),
  };
};

/** What the user chose for a page of a streaming site. */
export interface PageChoice {
  /** The page's own engine, as its lookup said: `aria2` for an address that is a file. */
  readonly engine: Engine;
  /** Only for `ytdlp`. */
  readonly media: Media | null;
}

/**
 * The page's address without its fragment, and what reaches its site: the
 * origin of the page that holds it as the referer (its own for a whole page,
 * the embedding one for a frame), the browser's user agent and the cookies.
 */
export const pageRequest = (
  pending: PendingDownload,
  cookies: ReadonlyArray<Cookie>,
  userAgent: string,
): ResolveRequest => {
  const url = new URL(pending.url);
  url.hash = "";
  const referer = referrerFor(pending.pageUrl, url.href);
  return {
    url: url.href,
    cookies,
    userAgent: cleanText(userAgent).slice(0, MAX_LINE),
    ...(referer === undefined ? {} : { referer }),
  };
};

/** The job for a page that was looked up: its engine and, for a streaming site, what to take. */
export const buildPageJob = (
  pending: PendingDownload,
  { fileName, tags }: Confirmed,
  { engine, media }: PageChoice,
  cookies: ReadonlyArray<Cookie>,
  userAgent: string,
): CreateJob => {
  const name = cleanText(fileName).trim();
  return {
    ...pageRequest(pending, cookies, userAgent),
    tags: parseTags(tags),
    engine,
    ...(engine === "ytdlp" && media !== null ? { media } : {}),
    ...(name === "" ? {} : { fileName: name }),
  };
};
