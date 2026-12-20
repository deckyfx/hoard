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
  readonly partitionKey?: { readonly topLevelSite?: string | undefined } | undefined;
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

/** The server rejects a whole job over one bad value, so such cookies stay. */
const isSendable = (text: string): boolean =>
  // eslint-disable-next-line no-control-regex
  text.length <= MAX_LINE && !/[\x00-\x1f]/.test(text);

/**
 * Turns browser cookies into the ones to send with a job: unpartitioned ones,
 * plus those partitioned for the site of the page the user clicked on. Cookies
 * partitioned for other sites never leave the browser.
 *
 * @param cookies - Every cookie the browser holds for the download's address.
 * @param pageUrl - Address of the top-level page.
 */
export const selectCookies = (
  cookies: ReadonlyArray<BrowserCookie>,
  pageUrl: string,
): ReadonlyArray<Cookie> =>
  cookies
    .filter((cookie) => {
      const site = cookie.partitionKey?.topLevelSite;
      return site === undefined || site === "" || isSameSite(pageUrl, site);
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
