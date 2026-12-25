/**
 * What a tab's player asked for: the addresses of HLS and DASH streams and of
 * separate subtitle files, told from the answers Chrome saw. Only rules here,
 * no browser APIs, so the service worker stays small.
 */

import { withoutMediaExtension } from "../../domain/mediaName.ts";

/** What an address leads to. */
export type StreamKind = "hls" | "dash" | "subtitle";

/** A found address as kept: with the page the tab showed, and when. */
export interface NotedStream extends FoundStream {
  /** As {@link pageOf} tells pages apart. */
  readonly page: string;
  readonly at: number;
}

/** Subtitle files as players name them. */
export const SUBTITLE_FORMATS = ["vtt", "srt", "ass", "ssa"] as const;
export type SubtitleFormat = (typeof SUBTITLE_FORMATS)[number];

/** One address a page loaded. It never holds cookies or headers. */
export interface FoundStream {
  readonly url: string;
  readonly kind: StreamKind;
  /** The frame that asked, whose cookie partition goes with a download. */
  readonly frameId: number;
  /** The document in it that asked: the frame may show another one later. */
  readonly documentId?: string | undefined;
  /** The origin of the document that asked, for the referer; `null` when Chrome does not say. */
  readonly origin: string | null;
  /** A subtitle's format, as {@link subtitleFormat} told it. */
  readonly format?: SubtitleFormat;
}

/** A separate subtitle file, to save beside its video. */
export interface SubtitleFile {
  readonly url: string;
  readonly format: SubtitleFormat;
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

/** The format of a subtitle: its path's ending, else its answer's `Content-Type`, else WebVTT. */
export const subtitleFormat = (url: string, contentType: string | undefined): SubtitleFormat => {
  const { pathname } = new URL(url);
  const ending = /\.([a-z]{3})$/i.exec(pathname)?.[1]?.toLowerCase();
  return (
    SUBTITLE_FORMATS.find((one) => one === ending) ??
    (/subrip/i.test(contentType ?? "") ? "srt" : "vtt")
  );
};

/** Adds an address once for each frame that asked; past {@link MAX_FOUND} the list stays as it is. */
export const addFound = <A extends FoundStream>(
  found: ReadonlyArray<A>,
  next: A,
): ReadonlyArray<A> =>
  found.length >= MAX_FOUND ||
  found.some(({ url, frameId }) => url === next.url && frameId === next.frameId)
    ? found
    : [...found, next];

/** Query fields a player changes while the video stays the same. */
const POSITION_FIELDS = ["t", "time", "start", "time_continue"];

/**
 * What tells a tab's pages apart. Many sites show the next video without
 * loading a page: only the address changes. The position in a video does not
 * count, nor a `#section`; a `#/route` does.
 */
export const pageOf = (address: string): string => {
  const url = URL.parse(address);
  if (url === null) return "";
  for (const field of POSITION_FIELDS) url.searchParams.delete(field);
  if (!/^#[/!]/.test(url.hash)) url.hash = "";
  return url.href;
};

/** A player may ask for the next video this long before the address follows. */
const AHEAD_MS = 5000;

/**
 * What is left once a tab shows another page: only what was asked for just
 * before, which belongs to the new one. The same array when nothing changes.
 */
export const movedTo = (
  found: ReadonlyArray<NotedStream>,
  page: string,
  now: number,
): ReadonlyArray<NotedStream> =>
  found.every((one) => one.page === page)
    ? found
    : found
        .filter((one) => one.page === page || now - one.at <= AHEAD_MS)
        .map((one) => ({ ...one, page }));

/** What to offer from the addresses a tab loaded. */
export interface Offered {
  /** The address each player started from, which has every quality. */
  readonly streams: ReadonlyArray<FoundStream>;
  /** The rest: mostly the single qualities a player loads after it. */
  readonly others: ReadonlyArray<FoundStream>;
  readonly subtitles: ReadonlyArray<FoundStream>;
}

/** An address without its query, which may name one path's languages. */
const pathOf = (address: string): string => {
  const { host, pathname } = new URL(address);
  return host + pathname;
};

/** A path with its numbers levelled, so the pieces of one track read the same. */
const levelled = (path: string): string => {
  const slash = path.indexOf("/");
  return path.slice(0, slash) + path.slice(slash).replace(/\d+/g, "#");
};

/**
 * Subtitles come whole or cut in many numbered pieces that belong to a stream,
 * which yt-dlp puts together itself: three or more paths alike are pieces. One
 * path asked with several queries is as many whole ones, such as its languages.
 */
const PIECES = 3;

/**
 * Sorts a tab's addresses. A player loads its stream's main address first and
 * then its qualities, from the same frame and host, so the first of each is
 * offered and the later ones are kept apart. An address several frames asked
 * for is offered once, as the first of them had it.
 */
export const offer = (found: ReadonlyArray<FoundStream>): Offered => {
  const seen = new Set<string>();
  const listed = new Set<string>();
  const streams: Array<FoundStream> = [];
  const others: Array<FoundStream> = [];
  for (const one of found) {
    if (one.kind === "subtitle") continue;
    const player = `${one.frameId} ${one.kind} ${new URL(one.url).host}`;
    if (!listed.has(one.url)) (seen.has(player) ? others : streams).push(one);
    listed.add(one.url);
    seen.add(player);
  }
  const texts = found.filter(
    ({ kind, url }, at) =>
      kind === "subtitle" && found.findIndex((other) => other.url === url) === at,
  );
  const paths = Map.groupBy(new Set(texts.map(({ url }) => pathOf(url))), levelled);
  return {
    streams,
    others,
    subtitles: texts.filter(({ url }) => (paths.get(levelled(pathOf(url)))?.length ?? 0) < PIECES),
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

/** Query fields that name a subtitle's language, where its path does not. */
const LANGUAGE_FIELDS = ["lang", "language", "locale", "srclang", "hl"];

/** What tells a subtitle from the others: its own name, then the language its query asks for. */
export const subtitleLabel = (url: string): string => {
  const own = shortName(url)
    .replace(/[/\\]/g, "_")
    .replace(/\.[A-Za-z0-9]{1,8}$/, "")
    .trim()
    .slice(0, 40);
  const { searchParams } = new URL(url);
  const language = LANGUAGE_FIELDS.map((field) => searchParams.get(field)).find(
    (value) => value !== null && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})?$/i.test(value),
  );
  return [own || "subtitles", language].filter(Boolean).join(".");
};

/**
 * The name a separate subtitle file is saved under, beside its video: the
 * video's name, then the subtitle's own, such as `Film.en.vtt`. Players find it there.
 */
export const subtitleFileName = (videoName: string, { url, format }: SubtitleFile): string =>
  // Room for the video's name in the 255 a file name may have.
  `${withoutMediaExtension(videoName.trim()).slice(0, 180) || "Video"}.${subtitleLabel(url)}.${format}`;
