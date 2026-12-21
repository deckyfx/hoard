import type { Cookie } from "../../domain/Job.ts";
import { MAX_LINE } from "./url.ts";

/** Most cookies the server accepts on one job. */
const MAX_COOKIES = 500;

/** The fields of a `chrome.cookies.Cookie` this module reads. */
export interface BrowserCookie {
  readonly domain: string;
  readonly path: string;
  readonly name: string;
  readonly value: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly hostOnly: boolean;
  readonly expirationDate?: number | undefined;
  readonly partitionKey?:
    | {
        readonly topLevelSite?: string | undefined;
        /** Newer Chrome tells apart a frame embedded by another site. */
        readonly hasCrossSiteAncestor?: boolean | undefined;
      }
    | undefined;
}

/**
 * Whether a page belongs to a cookie partition's top-level site
 * (`scheme://registrable-domain`).
 */
export const isSameSite = (pageUrl: string, topLevelSite: string): boolean => {
  const page = URL.parse(pageUrl);
  const site = URL.parse(topLevelSite);
  if (page === null || site === null || page.protocol !== site.protocol) return false;
  return page.hostname === site.hostname || page.hostname.endsWith(`.${site.hostname}`);
};

/** Whether the frame the link is in belongs to another site than the page. */
const isCrossSiteFrame = (pageUrl: string, frameUrl: string | null): boolean => {
  const page = URL.parse(pageUrl);
  const frame = frameUrl === null ? null : URL.parse(frameUrl);
  if (page === null || frame === null) return false;
  return !isSameSite(frameUrl ?? "", page.origin) && !isSameSite(pageUrl, frame.origin);
};

/** The server rejects a whole job over one bad value, so such cookies stay. */
const isSendable = (text: string): boolean =>
  // eslint-disable-next-line no-control-regex
  text.length <= MAX_LINE && !/[\x00-\x1f]/.test(text);

/**
 * Turns browser cookies into the ones to send with a job: unpartitioned ones,
 * plus those partitioned for the site of the page the user clicked on, in the
 * same kind of frame (the page itself, or one embedded by another site, when
 * Chrome says which). Other partitioned cookies never leave the browser.
 *
 * @param cookies - Every cookie the browser holds for the download's address.
 * @param pageUrl - Address of the top-level page.
 * @param frameUrl - The frame the link is in, `null` when it is the page itself.
 */
export const selectCookies = (
  cookies: ReadonlyArray<BrowserCookie>,
  pageUrl: string,
  frameUrl: string | null = null,
): ReadonlyArray<Cookie> =>
  cookies
    .filter((cookie) => {
      const site = cookie.partitionKey?.topLevelSite;
      if (site === undefined || site === "") return true;
      if (!isSameSite(pageUrl, site)) return false;
      const embedded = cookie.partitionKey?.hasCrossSiteAncestor;
      return embedded === undefined || embedded === isCrossSiteFrame(pageUrl, frameUrl);
    })
    .filter((cookie) => isSendable(cookie.name) && isSendable(cookie.value))
    .slice(0, MAX_COOKIES)
    .map(({ domain, path, name, value, secure, httpOnly, hostOnly, expirationDate }) => ({
      domain,
      path,
      name,
      value,
      secure,
      httpOnly,
      hostOnly,
      ...(expirationDate === undefined ? {} : { expirationDate }),
    }));
