import type { Cookie, CreateJob } from "../../../domain/Job.ts";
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
