import type { Cookie } from "../../domain/Job.ts";
import type { PartitionKey } from "./Settings.ts";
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
  readonly partitionKey?: PartitionKey | undefined;
}

/** Whether a cookie belongs to no partition. */
const isUnpartitioned = (key: PartitionKey | undefined): boolean =>
  key === undefined || (key.topLevelSite ?? "") === "";

/** Whether two keys name the same partition. */
const samePartition = (first: PartitionKey, second: PartitionKey): boolean =>
  first.topLevelSite === second.topLevelSite &&
  (first.hasCrossSiteAncestor ?? false) === (second.hasCrossSiteAncestor ?? false);

/** The server rejects a whole job over one bad value, so such cookies stay. */
const isSendable = (text: string): boolean =>
  // eslint-disable-next-line no-control-regex
  text.length <= MAX_LINE && !/[\x00-\x1f]/.test(text);

/**
 * Turns browser cookies into the ones to send with a job: unpartitioned ones,
 * plus those in the very partition Chrome reported for the clicked frame.
 * Without that partition no partitioned cookie is sent, as nothing else tells
 * contexts of one site apart, and neither the job nor aria2 can correct it.
 *
 * @param cookies - Cookies the browser holds for the download's address.
 * @param partition - The partition of the clicked frame, `null` if unknown.
 */
export const selectCookies = (
  cookies: ReadonlyArray<BrowserCookie>,
  partition: PartitionKey | null,
): ReadonlyArray<Cookie> =>
  cookies
    .filter(({ partitionKey }) =>
      partitionKey === undefined || isUnpartitioned(partitionKey)
        ? true
        : partition !== null && samePartition(partitionKey, partition),
    )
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
