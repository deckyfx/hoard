/**
 * The probe of a direct file before it is added: one request for its first
 * byte, through the guard proxy, with the cookies, referer and user agent a
 * download would send. It reads only the answer's head: size, type, name and
 * whether a range was honoured. Nothing is stored.
 */
import type { Cookie } from "../../domain/Job.ts";
import { LOOKUP_LIMITS, type ResolvedFile } from "../../domain/Resolve.ts";
import type { GuardProxy } from "./guardProxy.ts";

/** Redirects a probe follows, each hop checked by the guard proxy. */
const MAX_REDIRECTS = 5;

/** What a probe sends, as a download would. */
export interface ProbeInput {
  readonly url: string;
  /** Only an origin, as for a download. */
  readonly referer: string | null;
  readonly userAgent: string | null;
  readonly cookies: ReadonlyArray<Cookie>;
  /** Sent too, for media a plugin found. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** What a probe found: the facts to show, and a file name the server gave, if any. */
export interface Probed {
  readonly file: ResolvedFile;
  /** From `Content-Disposition`; `null` when the server named none. */
  readonly fileName: string | null;
}

/** Text without control characters, at most `max` characters; `null` when empty. */
const plain = (value: string | null, max: number): string | null => {
  if (value === null) return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return text === "" ? null : text.slice(0, max);
};

/**
 * The cookies that go with one request: those whose domain, path and secure
 * flag match the address, and that have not expired, as a browser and aria2
 * pick them.
 */
export const cookiesFor = (
  cookies: ReadonlyArray<Cookie>,
  url: URL,
  now: number = Date.now(),
): ReadonlyArray<Cookie> => {
  const host = url.hostname.toLowerCase();
  return cookies.filter((cookie) => {
    const domain = cookie.domain.replace(/^\.+/, "").toLowerCase();
    const domainOk = cookie.hostOnly
      ? host === domain
      : host === domain || host.endsWith(`.${domain}`);
    const path = cookie.path || "/";
    const pathOk =
      url.pathname === path || url.pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
    const secureOk = !cookie.secure || url.protocol === "https:";
    const fresh = cookie.expirationDate === undefined || cookie.expirationDate * 1000 > now;
    return domain !== "" && domainOk && pathOk && secureOk && fresh;
  });
};

/** The `Cookie` header for one request, from {@link cookiesFor}; `null` for none. */
export const cookieHeader = (
  cookies: ReadonlyArray<Cookie>,
  url: URL,
  now: number = Date.now(),
): string | null => {
  const matching = cookiesFor(cookies, url, now);
  return matching.length === 0
    ? null
    : matching.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
};

/** The file name of a `Content-Disposition` header: `filename*` (UTF-8) first, then `filename`. */
export const dispositionName = (header: string | null): string | null => {
  if (header === null) return null;
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)?.[1];
  if (extended !== undefined) {
    try {
      return plain(decodeURIComponent(extended.trim().replace(/^"|"$/g, "")), 255);
    } catch {
      // A broken escape: the plain name below, if any.
    }
  }
  const quoted = /filename\s*=\s*"([^"]*)"/.exec(header)?.[1];
  const bare = /filename\s*=\s*([^;"\s]+)/.exec(header)?.[1];
  return plain(quoted ?? bare ?? null, 255);
};

/** A size from `Content-Range: bytes 0-0/<total>`; `null` when the total is not given. */
const rangeTotal = (header: string | null): number | null => {
  const total = /\/(\d+)\s*$/.exec(header ?? "")?.[1];
  const size = total === undefined ? Number.NaN : Number(total);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
};

/** A size from `Content-Length`; `null` when absent. */
const lengthOf = (header: string | null): number | null => {
  const size = header === null ? Number.NaN : Number(header);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
};

/** Facts that say nothing beyond the host. */
const unknownAt = (url: URL): Probed => ({
  file: { host: url.hostname, sizeBytes: null, contentType: null, resumable: null },
  fileName: null,
});

/**
 * Asks for the file's first byte (`Range: bytes=0-0`) through the guard proxy.
 * A 206 says it resumes and gives its size; a 200 gives the size and says it
 * does not. Redirects are followed by hand, at most {@link MAX_REDIRECTS},
 * each through the proxy, so a refused host stops the probe with nothing
 * learned from it. Never fails: what it cannot learn is `null`.
 *
 * @param proxy - The guard proxy downloads go through.
 * @param input - What a download of the address would send.
 * @param timeoutMs - How long the probe may take in all.
 */
export const probeFile = async (
  proxy: GuardProxy,
  input: ProbeInput,
  timeoutMs: number = LOOKUP_LIMITS.probeSeconds * 1000,
): Promise<Probed> => {
  let url = new URL(input.url);
  const session = proxy.open(() => {});
  const via = new URL(session.url);
  via.username = session.user;
  via.password = session.password;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
      const headers: Record<string, string> = {
        ...input.headers,
        range: "bytes=0-0",
        "accept-encoding": "identity",
      };
      if (input.userAgent !== null) headers["user-agent"] = input.userAgent;
      if (input.referer !== null) headers["referer"] = input.referer;
      const cookie = cookieHeader(input.cookies, url);
      if (cookie !== null) headers["cookie"] = cookie;
      const response = await fetch(url, {
        method: "GET",
        redirect: "manual",
        proxy: via.href,
        headers,
        signal,
      });
      await response.body?.cancel().catch(() => undefined);
      // The proxy refused the host: nothing it said is the file's.
      if (session.refusal() !== null) return unknownAt(url);
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location !== null) {
        const next = URL.parse(location, url);
        if (next === null || (next.protocol !== "http:" && next.protocol !== "https:")) {
          return unknownAt(url);
        }
        url = next;
        continue;
      }
      if (response.status !== 200 && response.status !== 206) return unknownAt(url);
      return {
        file: {
          host: url.hostname,
          sizeBytes:
            response.status === 206
              ? rangeTotal(response.headers.get("content-range"))
              : lengthOf(response.headers.get("content-length")),
          contentType: plain(
            response.headers.get("content-type")?.split(";")[0] ?? null,
            LOOKUP_LIMITS.contentTypeLength,
          ),
          resumable: response.status === 206,
        },
        fileName: dispositionName(response.headers.get("content-disposition")),
      };
    }
    return unknownAt(url);
  } catch {
    // Unreachable, refused or too slow: the size and kind stay unknown.
    return unknownAt(url);
  } finally {
    session.close();
  }
};
