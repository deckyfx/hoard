/** Checks of what a client sends for an address, shared by adding a job and looking one up. */
import { Effect } from "effect";

import { type Cookie, UrlRefused } from "../../domain/Job.ts";

const CONTROL = /[\u0000-\u001f\u007f]/;

/** The fields of a request that reach the site. */
export interface AddressFields {
  readonly url: string;
  readonly referer?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly cookies: ReadonlyArray<Cookie>;
}

/**
 * Only the origin of a referer. The downloader sends it to every redirect hop,
 * so a path or query token would reach other hosts.
 */
export const originOnly = (referer: string | undefined): string | null => {
  const url = referer ? URL.parse(referer) : null;
  return url && (url.protocol === "http:" || url.protocol === "https:") ? `${url.origin}/` : null;
};

/** Rejects input that could add a line to a downloader's input or cookie file, or an address Hoard does not fetch. */
export const checkAddress = (input: AddressFields): Effect.Effect<URL, UrlRefused> => {
  const refuse = (reason: string) => Effect.fail(new UrlRefused({ reason }));
  const values = [
    input.url,
    input.referer ?? "",
    input.userAgent ?? "",
    ...input.cookies.flatMap((cookie) => [cookie.domain, cookie.path, cookie.name, cookie.value]),
  ];
  if (values.some((value) => CONTROL.test(value))) {
    return refuse("The request contains control characters");
  }
  const url = URL.parse(input.url);
  if (!url) return refuse("Not a valid URL");
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return refuse("Only http and https URLs can be downloaded");
  }
  // The job's URL is stored and shown to clients as it is.
  if (url.username || url.password)
    return refuse("The URL must not contain a user name or password");
  return Effect.succeed(url);
};
