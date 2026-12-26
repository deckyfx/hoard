/**
 * Plugins as the downloads use them: an address a plugin is for is asked
 * about anew before each lookup and each download, as what it finds expires.
 */
import { extname } from "node:path";

import { Effect, Option, Schema } from "effect";

import type { Cookie } from "../../domain/Job.ts";
import { PLUGIN_LIMITS, PluginMedia, type PluginMediaKind } from "../../domain/Plugin.ts";
import { sanitizeFileName } from "../jobs/fileName.ts";
import { checkAddress } from "../jobs/requestChecks.ts";
import type { ClaimPlugin, PluginClaim } from "../ports/Plugins.ts";
import { askPlugin, PluginProblem } from "../plugins/run.ts";
import type { GuardProxy } from "./guardProxy.ts";
import { cookiesFor } from "./probe.ts";

/** What reaches a site, for a download and a lookup alike. */
export interface SiteRequest {
  readonly url: string;
  readonly referer: string | null;
  readonly userAgent: string | null;
  readonly cookies: ReadonlyArray<Cookie>;
}

/** The media a plugin found, as a request for it. */
export interface SiteMedia extends SiteRequest {
  readonly kind: PluginMediaKind;
  /** Sent besides the referer and user agent. */
  readonly headers: Readonly<Record<string, string>>;
  /** The plugin's name, for the job's log. */
  readonly plugin: string;
  /** The same for the same media, whatever its address is by now. */
  readonly identity: string;
  /** A name for the file: the video's title, else what the address ends with. `null` leaves it to the server. */
  readonly fileName: string | null;
}

/** The plugin found nothing. `reason` names it, and is safe to show. */
export class SiteFailed extends Schema.TaggedError<SiteFailed>()("SiteFailed", {
  reason: Schema.String,
}) {}

/** Finds the media behind addresses that plugins are for. */
export interface Sites {
  /** Whether a plugin is for this address. */
  claims(url: string): boolean;
  /** The media there, or `null` when no plugin is for the address. */
  find(request: SiteRequest): Effect.Effect<SiteMedia | null, SiteFailed>;
}

const decodeMedia = Schema.decodeUnknownOption(PluginMedia);

/** What an address ends with, to tell its file from others. */
const lastPart = (url: string): string => {
  const { pathname, hostname } = new URL(url);
  const last = pathname.split("/").filter(Boolean).at(-1) ?? hostname;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};

const nameOf = (url: string, media: PluginMedia): string | null => {
  const title = sanitizeFileName(media.title ?? "");
  if (media.kind !== "file") return title ?? sanitizeFileName(lastPart(url));
  // A file keeps its own ending; without one, the server's name is better.
  const ending = extname(new URL(media.url).pathname);
  return title === null || ending === "" ? null : sanitizeFileName(`${title}${ending}`);
};

/** The plugin's media as a request; its own referer and user agent win over the job's. */
const mediaRequest = (
  request: SiteRequest,
  { id, name: plugin }: PluginClaim,
  media: PluginMedia,
): SiteMedia => {
  let { referer, userAgent } = request;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(media.headers ?? {})) {
    if (/^referer$/i.test(name)) referer = value;
    else if (/^user-agent$/i.test(name)) userAgent = value;
    else headers[name] = value;
  }
  const { host, pathname } = new URL(media.url);
  return {
    url: media.url,
    kind: media.kind,
    referer,
    userAgent,
    // Each still goes only to its own domain.
    cookies: request.cookies,
    headers,
    plugin,
    identity: JSON.stringify([id, media.id ?? null, media.id ? null : host + pathname]),
    fileName: nameOf(request.url, media),
  };
};

/**
 * {@link Sites} over the installed plugins. Each run gets its own session of
 * the guard proxy, which refuses the addresses a download may not reach. That
 * holds for what the plugin sends through it: a plugin is not sandboxed.
 */
export const makeSites = (
  claim: ClaimPlugin,
  proxy: GuardProxy,
  timeoutMs: number = PLUGIN_LIMITS.resolveSeconds * 1000,
): Sites => ({
  claims: (url) => claim(url) !== null,
  find: (request) =>
    Effect.gen(function* () {
      const plugin = claim(request.url);
      if (plugin === null) return null;
      const failed = (reason: string) => new SiteFailed({ reason: `${plugin.name}: ${reason}` });
      const answer = yield* Effect.tryPromise({
        try: async (signal) => {
          const session = proxy.open(() => {});
          const via = new URL(session.url);
          via.username = session.user;
          via.password = session.password;
          try {
            return await askPlugin({
              script: plugin.script,
              method: "resolve",
              params: {
                url: request.url,
                referer: request.referer,
                userAgent: request.userAgent,
                // Only those a browser would send with this address.
                cookies: cookiesFor(request.cookies, new URL(request.url)).map(
                  ({ name, value }) => ({ name, value }),
                ),
              },
              proxyUrl: via.href.replace(/\/$/, ""),
              timeoutMs,
              signal,
            });
          } catch (error) {
            throw new PluginProblem(
              session.refusal() ??
                (error instanceof PluginProblem ? error.message : "It failed").replaceAll(
                  session.password,
                  "…",
                ),
            );
          } finally {
            session.close();
          }
        },
        catch: (error) => failed(error instanceof PluginProblem ? error.message : "It failed"),
      });
      const media = Option.getOrNull(decodeMedia(answer));
      // The pattern lets through what no URL is, such as `https://%`.
      if (media === null || !URL.canParse(media.url))
        return yield* failed("Its answer is not one Hoard understands");
      const found = mediaRequest(request, plugin, media);
      yield* checkAddress({
        url: found.url,
        cookies: [],
        ...(found.referer === null ? {} : { referer: found.referer }),
        ...(found.userAgent === null ? {} : { userAgent: found.userAgent }),
      }).pipe(Effect.mapError(({ reason }) => failed(reason)));
      return found;
    }),
});
