/**
 * What a tab's player asked for: the addresses of HLS and DASH streams and of
 * separate subtitle files, told from the answers Chrome saw. Only rules here,
 * no browser APIs, so the service worker stays small.
 */

/** What an address leads to. */
export type StreamKind = "hls" | "dash" | "subtitle";

/** One address a page loaded. It never holds cookies or headers. */
export interface FoundStream {
  readonly url: string;
  readonly kind: StreamKind;
  /** The frame that asked, whose cookie partition goes with a download. */
  readonly frameId: number;
  /** The origin of the document that asked, for the referer; `null` when Chrome does not say. */
  readonly origin: string | null;
}

/** Most addresses kept for one tab. */
export const MAX_FOUND = 100;

/** Longest address kept. */
const MAX_URL = 8192;

/** Path endings that name one. Segments (`.ts`, `.m4s`) are left out on purpose. */
const BY_EXTENSION: ReadonlyArray<readonly [RegExp, StreamKind]> = [
  [/\.m3u8$/i, "hls"],
  [/\.mpd$/i, "dash"],
  [/\.(?:vtt|srt|ass|ssa)$/i, "subtitle"],
];

/** Content types, for addresses that do not say. */
const BY_CONTENT_TYPE: ReadonlyMap<string, StreamKind> = new Map([
  ["application/vnd.apple.mpegurl", "hls"],
  ["application/x-mpegurl", "hls"],
  ["audio/mpegurl", "hls"],
  ["audio/x-mpegurl", "hls"],
  ["application/dash+xml", "dash"],
  ["text/vtt", "subtitle"],
  ["application/x-subrip", "subtitle"],
]);

/** Names of the preview pictures players load as WebVTT, which are no subtitles. */
const PREVIEWS = /thumb|sprite|storyboard|preview/i;

/**
 * What an answer is, or `null` for anything not worth listing.
 *
 * @param url - The address; only its path is read, never its query.
 * @param contentType - The answer's `Content-Type`, if any.
 */
export const classify = (url: string, contentType: string | undefined): StreamKind | null => {
  const address = URL.parse(url);
  if (address === null || !/^https?:$/.test(address.protocol) || url.length > MAX_URL) return null;
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const kind =
    BY_EXTENSION.find(([ending]) => ending.test(address.pathname))?.[1] ??
    BY_CONTENT_TYPE.get(type) ??
    null;
  return kind === "subtitle" && PREVIEWS.test(address.pathname) ? null : kind;
};

/** Adds an address once; past {@link MAX_FOUND} the list stays as it is. */
export const addFound = (
  found: ReadonlyArray<FoundStream>,
  next: FoundStream,
): ReadonlyArray<FoundStream> =>
  found.length >= MAX_FOUND || found.some(({ url }) => url === next.url) ? found : [...found, next];

/** What to offer from the addresses a tab loaded. */
export interface Offered {
  /** The address each player started from, which has every quality. */
  readonly streams: ReadonlyArray<FoundStream>;
  /** The rest: mostly the single qualities a player loads after it. */
  readonly others: ReadonlyArray<FoundStream>;
  readonly subtitles: ReadonlyArray<FoundStream>;
}

/** A path with its numbers levelled, so the pieces of one track read the same. */
const pattern = (url: string): string => {
  const { host, pathname } = new URL(url);
  return host + pathname.replace(/\d+/g, "#");
};

/**
 * Subtitles come whole or cut in many numbered pieces that belong to a stream,
 * which yt-dlp puts together itself: three or more alike are pieces.
 */
const PIECES = 3;

/**
 * Sorts a tab's addresses. A player loads its stream's main address first and
 * then its qualities, from the same frame and host, so the first of each is
 * offered and the later ones are kept apart.
 */
export const offer = (found: ReadonlyArray<FoundStream>): Offered => {
  const seen = new Set<string>();
  const streams: Array<FoundStream> = [];
  const others: Array<FoundStream> = [];
  for (const one of found) {
    if (one.kind === "subtitle") continue;
    const player = `${one.frameId} ${one.kind} ${new URL(one.url).host}`;
    (seen.has(player) ? others : streams).push(one);
    seen.add(player);
  }
  const texts = found.filter(({ kind }) => kind === "subtitle");
  const counts = Map.groupBy(texts, ({ url }) => pattern(url));
  return {
    streams,
    others,
    subtitles: texts.filter(({ url }) => (counts.get(pattern(url))?.length ?? 0) < PIECES),
  };
};

/** The number on the toolbar icon; empty for none. */
export const badgeText = (found: ReadonlyArray<FoundStream>): string => {
  const { length } = offer(found).streams;
  return length === 0 ? "" : String(length);
};

/** An address's last part, decoded, to tell it from the others. */
export const shortName = (url: string): string => {
  const { pathname, host } = new URL(url);
  const last = pathname.split("/").filter(Boolean).pop() ?? host;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};

/**
 * The name a separate subtitle file is saved under, beside its video: the
 * video's name, then the subtitle's own, such as `Film.en.vtt`. Players find it there.
 */
export const subtitleFileName = (videoName: string, url: string): string => {
  const last = shortName(url).replace(/[/\\]/g, "_");
  const extension = /\.(vtt|srt|ass|ssa)$/i.exec(last)?.[1]?.toLowerCase() ?? "vtt";
  const own =
    last
      .replace(/\.[A-Za-z0-9]{1,8}$/, "")
      .trim()
      .slice(0, 40) || "subtitles";
  // Room for the video's name in the 255 a file name may have.
  return `${videoName.trim().slice(0, 180) || "Video"}.${own}.${extension}`;
};
