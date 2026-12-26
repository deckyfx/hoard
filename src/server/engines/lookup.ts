/**
 * The format lookup: `yt-dlp -J` on an address, behind the guard proxy, read
 * into a small, bounded answer. yt-dlp's own output never leaves this module.
 */
import { closeSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { Effect, Predicate } from "effect";

import { SUBTITLE_LANG, UrlRefused } from "../../domain/Job.ts";
import {
  LOOKUP_LIMITS,
  LookupBusy,
  LookupFailed,
  type Resolved,
  type ResolvedAudio,
  type ResolvedQuality,
  type ResolvedSubtitle,
  type ResolveRequest,
} from "../../domain/Resolve.ts";
import { sanitizeFileName } from "../jobs/fileName.ts";
import type { HostGuard } from "../jobs/hostGuard.ts";
import { checkAddress, originOnly } from "../jobs/requestChecks.ts";
import type { PageLookup } from "../ports/PageLookup.ts";
import { childEnvironment } from "./aria2.ts";
import { openCookieFile, openPrivateFile } from "./cookieFile.ts";
import type { GuardProxy } from "./guardProxy.ts";
import { type Probed, probeFile } from "./probe.ts";
import type { SiteMedia, Sites } from "./sites.ts";
import {
  absoluteOptions,
  baseArguments,
  configFile,
  eachLine,
  errorReason,
  EXIT_FILTERED,
  FILTER_REFUSED,
  currentOptions,
  signalGroup,
  type YtdlpOptions,
  type YtdlpSource,
} from "./ytdlp.ts";

/** Everything yt-dlp is run with for a lookup; the config, cookies and address come on other streams. */
export const lookupArguments = (
  options: YtdlpOptions,
  hasCookies: boolean,
): ReadonlyArray<string> => [
  ...baseArguments(options, hasCookies),
  // One JSON document about the address, and nothing downloaded.
  "-J",
  // A playlist is told by its type alone: its entries are not looked up one by one.
  "--flat-playlist",
  "--batch-file",
  "-",
];

/** Text without control characters, trimmed, at most `max` characters. */
const shownText = (value: unknown, max: number): string | null => {
  if (!Predicate.isString(value)) return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return text === "" ? null : [...text].slice(0, max).join("");
};

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** A whole, positive size or count, or `null`. */
const positive = (value: unknown): number | null =>
  Predicate.isNumber(value) && Number.isFinite(value) && value > 0 ? Math.round(value) : null;

/** The language names a site gives, or the ones `Intl` knows. */
const languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

/** The name to show for a subtitle language: the site's, else the language's, else its code. */
const subtitleName = (lang: string, tracks: unknown): string => {
  const given = list(tracks)
    .map((track) => shownText(record(track)["name"], LOOKUP_LIMITS.subtitleNameLength))
    .find((name) => name !== null);
  if (given) return given;
  try {
    return languageNames.of(lang) ?? lang;
  } catch {
    return lang;
  }
};

/** The subtitle languages of one of yt-dlp's subtitle maps, those whose code is one Hoard takes. */
const subtitlesOf = (tracks: unknown, auto: boolean): ReadonlyArray<ResolvedSubtitle> =>
  Object.entries(record(tracks))
    .filter(([lang, found]) => SUBTITLE_LANG.test(lang) && list(found).length > 0)
    .map(([lang, found]) => ({ lang, name: subtitleName(lang, found), auto }));

/**
 * The subtitles to offer: the site's own, then its automatic ones only for
 * languages it has no track of its own for. yt-dlp takes a language's own
 * track whenever there is one, so an automatic one beside it could not be had.
 */
const offeredSubtitles = (page: Readonly<Record<string, unknown>>) => {
  const given = subtitlesOf(page["subtitles"], false);
  const langs = new Set(given.map(({ lang }) => lang));
  return [
    ...given,
    ...subtitlesOf(page["automatic_captions"], true).filter(({ lang }) => !langs.has(lang)),
  ];
};

/**
 * A video height to offer: the smaller side, as sites name a quality (a
 * portrait 1080×1920 video is 1080p), within what `Media` takes.
 */
const heightOf = (format: Readonly<Record<string, unknown>>): number | null => {
  if (format["vcodec"] === "none") return null;
  const height = positive(format["height"]);
  const width = positive(format["width"]);
  const side = height !== null && width !== null ? Math.min(height, width) : height;
  return side !== null && side <= 8640 ? side : null;
};

/** An http(s) address no longer than `max`, as it is sent on (normalized), or `null`. */
const webAddress = (value: unknown, max: number): string | null => {
  if (!Predicate.isString(value) || value.length > max) return null;
  const url = URL.parse(value);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  // Normalizing can lengthen it, by escaping what it holds.
  return url.href.length <= max ? url.href : null;
};

/** The last part of an address's path, decoded, when it looks like a file name. */
const fileNameIn = (address: string): string => {
  const segment = URL.parse(address)?.pathname.split("/").pop() ?? "";
  try {
    return /[^.]\.[A-Za-z0-9]{1,8}$/.test(segment) ? decodeURIComponent(segment) : "";
  } catch {
    return "";
  }
};

/** yt-dlp's size of one format, exact or approximate; never computed from a bitrate. */
const sizeOf = (format: Readonly<Record<string, unknown>>): number | null =>
  positive(format["filesize"]) ?? positive(format["filesize_approx"]);

/** A codec yt-dlp names, or `null` when it does not say. */
const codecOf = (value: unknown): string | null =>
  Predicate.isString(value) && value !== "" && value !== "none" ? value.toLowerCase() : null;

const isH264 = (codec: string | null) => codec !== null && /^(avc|h264)/.test(codec);
const isAac = (codec: string | null) => codec !== null && /^(mp4a|aac)/.test(codec);

/** Whether a format has sound: yt-dlp says `none` for one without. */
const hasSound = (format: Readonly<Record<string, unknown>>) => format["acodec"] !== "none";

/**
 * How far a video codec is from the engine's `vcodec:h264`, as yt-dlp sorts
 * it: H.264, then what is below it, then the ones above it from the nearest.
 */
const codecRank = (codec: string | null): number => {
  if (isH264(codec)) return 0;
  if (codec === null) return 6;
  if (/^av0?1/.test(codec)) return 5;
  if (/^vp0?9\.0?2/.test(codec)) return 4;
  if (/^vp0?9/.test(codec)) return 3;
  if (/^([hx]265|he?vc?)/.test(codec)) return 2;
  return 1;
};

/** A format's own file extension, or `null` when yt-dlp does not say. */
const extOf = (format: Readonly<Record<string, unknown>>): string | null =>
  Predicate.isString(format["ext"]) ? format["ext"].toLowerCase() : null;

/** The codecs yt-dlp merges into MP4, as its `get_compatible_ext` names them. */
const MP4_CODECS = new Set(["av1", "hevc", "avc1", "mp4a", "ac-4", "h264", "aacl", "ec-3"]);
/** Whether yt-dlp would put `codec` in an MP4: it compares the part before the dot, without zeros. */
const fitsMp4 = (codec: string) =>
  MP4_CODECS.has((codec.split(".")[0] ?? "").replaceAll("0", "").toLowerCase());

/**
 * The container yt-dlp saves the parts in, with the engine's
 * `--merge-output-format mp4/mkv`: MP4 when both codecs fit it, else MKV,
 * whatever the parts' own extensions. One format alone is not merged and keeps
 * its own; `null` when that is neither, or when yt-dlp does not say enough.
 */
const containerFor = (
  video: Readonly<Record<string, unknown>>,
  sound: Readonly<Record<string, unknown>> | null,
): ResolvedQuality["container"] => {
  const videoExt = extOf(video);
  if (sound === null && videoExt !== null) {
    return videoExt === "mp4" || videoExt === "mkv" ? videoExt : null;
  }
  const videoCodec = codecOf(video["vcodec"]);
  const heard = sound ?? video;
  const silent = !hasSound(heard);
  const soundCodec = codecOf(heard["acodec"]);
  if (videoCodec === null || (soundCodec === null && !silent)) return null;
  return fitsMp4(videoCodec) && (soundCodec === null || fitsMp4(soundCodec)) ? "mp4" : "mkv";
};

/**
 * The format yt-dlp would rank first once resolution and codec are equal:
 * the largest known size (its default sort puts `size` before the bitrate),
 * then the highest bitrate. `null` for none.
 */
const top = (
  formats: ReadonlyArray<Readonly<Record<string, unknown>>>,
): Readonly<Record<string, unknown>> | null => {
  const rank = (format: Readonly<Record<string, unknown>>) =>
    [sizeOf(format) ?? -1, positive(format["tbr"]) ?? positive(format["abr"]) ?? 0] as const;
  return formats.reduce<Readonly<Record<string, unknown>> | null>((best, format) => {
    if (best === null) return format;
    const [size, rate] = rank(format);
    const [bestSize, bestRate] = rank(best);
    return size > bestSize || (size === bestSize && rate > bestRate) ? format : best;
  }, null);
};

/** The sound-only formats, best first by yt-dlp's preference for a video: AAC, then bitrate. */
const soundOnly = (formats: ReadonlyArray<Readonly<Record<string, unknown>>>) =>
  formats.filter((format) => format["vcodec"] === "none" && hasSound(format));

/**
 * What a video download capped at `height` would most likely take, as
 * `-f bv*+ba/b -S res:H,vcodec:h264,acodec:aac` picks it: of the formats of
 * that height, H.264 first, else the nearest to it, then the largest, with the best sound
 * (AAC first) unless the format has its own. Its size is the formats' sizes
 * added up, or `null` when one is unknown.
 */
const qualityAt = (
  formats: ReadonlyArray<Readonly<Record<string, unknown>>>,
  height: number,
): ResolvedQuality => {
  const atHeight = formats.filter((format) => heightOf(format) === height);
  const rankOf = (format: Readonly<Record<string, unknown>>) =>
    codecRank(codecOf(format["vcodec"]));
  const nearest = Math.min(...atHeight.map(rankOf));
  const video = top(atHeight.filter((format) => rankOf(format) === nearest));
  if (video === null) return { height, bytes: null, container: null };
  const sounds = soundOnly(formats);
  const aac = sounds.filter((format) => isAac(codecOf(format["acodec"])));
  const sound = hasSound(video) ? null : top(aac.length > 0 ? aac : sounds);
  const parts = sound === null ? [video] : [video, sound];
  const sizes = parts.map(sizeOf);
  return {
    height,
    bytes: sizes.every((size) => size !== null) ? sizes.reduce((sum, size) => sum + size, 0) : null,
    container: containerFor(video, sound),
  };
};

/** What "Audio only" would save, as `-f ba[ext=m4a]/ba/b -x` picks it. */
const audioOf = (formats: ReadonlyArray<Readonly<Record<string, unknown>>>): ResolvedAudio => {
  const sounds = soundOnly(formats);
  const m4a = sounds.filter((format) => format["ext"] === "m4a");
  const alone = top(m4a.length > 0 ? m4a : sounds);
  const sound = alone ?? top(formats.filter(hasSound));
  if (sound === null) return { bytes: null, ext: null };
  const codec = codecOf(sound["acodec"]);
  const ext =
    sound["ext"] === "m4a" || isAac(codec)
      ? "m4a"
      : codec === "opus"
        ? "opus"
        : codec === "mp3"
          ? "mp3"
          : null;
  // Taken out of a video, the sound is smaller than that video by an unknown amount.
  return { bytes: alone === null ? null : sizeOf(alone), ext };
};

/** The last part of an address's path, decoded, whatever it looks like; empty when there is none. */
const lastSegment = (address: string): string => {
  const segment = URL.parse(address)?.pathname.split("/").pop() ?? "";
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
};

/**
 * What yt-dlp's `-J` answer says, picked field by field, each bounded. A
 * direct file is yt-dlp's generic extractor returning the address itself, at
 * most one format, as `direct`: aria2's, which resumes and splits it.
 *
 * @param url - The address that was looked up.
 * @returns The answer, or why there is none.
 */
export const summarize = (info: unknown, url: string): Resolved | LookupFailed => {
  const page = record(info);
  const type = page["_type"];
  if (type === "playlist" || type === "multi_video") {
    return new LookupFailed({
      kind: "playlist",
      reason: "This address is a playlist. Send the page of one of its videos instead.",
    });
  }
  const formats = list(page["formats"]).map(record);
  const direct =
    page["extractor_key"] === "Generic" && page["direct"] === true && formats.length <= 1;
  const heights = [...new Set(formats.map(heightOf).filter((height) => height !== null))]
    .sort((a, b) => b - a)
    .slice(0, LOOKUP_LIMITS.heights);
  const title = shownText(page["title"], LOOKUP_LIMITS.titleLength) ?? "";
  const ext =
    Predicate.isString(page["ext"]) && /^[A-Za-z0-9]{1,8}$/.test(page["ext"]) ? page["ext"] : null;
  // yt-dlp's word for a direct link of unknown type, not an extension.
  const known = ext !== null && ext !== "unknown_video" ? ext : null;
  const named =
    title !== "" && known !== null ? `${title}.${known}` : direct ? fileNameIn(url) : title;
  const duration = page["duration"];
  const hasAudio = formats.length === 0 || formats.some(hasSound);
  const uploader =
    shownText(page["channel"], LOOKUP_LIMITS.uploaderLength) ??
    shownText(page["uploader"], LOOKUP_LIMITS.uploaderLength);
  return {
    engine: direct ? "aria2" : "ytdlp",
    title,
    uploader: direct ? null : uploader,
    durationSeconds:
      Predicate.isNumber(duration) && Number.isFinite(duration) && duration >= 0
        ? Math.round(duration)
        : null,
    thumbnail: webAddress(page["thumbnail"], LOOKUP_LIMITS.thumbnailLength),
    heights,
    qualities: direct ? [] : heights.map((height) => qualityAt(formats, height)),
    // yt-dlp says `none` for a format without sound; a format it knows nothing about may have it.
    hasAudio,
    audio: direct || !hasAudio ? null : audioOf(formats),
    subtitles: offeredSubtitles(page).slice(0, LOOKUP_LIMITS.subtitles),
    suggestedName: (named === "" ? null : sanitizeFileName(named)) ?? "",
    file: null,
  };
};

/**
 * The answer for an address that is a file: yt-dlp said so, knows nothing
 * about it, or could not start (as an `auto` job treats it), with what the
 * probe found. The name is the server's, else the address's, else `fallbackName`.
 */
export const fileAnswer = (url: string, probed: Probed, fallbackName = ""): Resolved => {
  const name =
    sanitizeFileName(probed.fileName ?? "") ??
    sanitizeFileName(fileNameIn(url)) ??
    sanitizeFileName(fallbackName) ??
    sanitizeFileName(lastSegment(url)) ??
    "";
  return {
    engine: "aria2",
    // A file's title is its name: yt-dlp's for it is often a redirect's token.
    title: name,
    uploader: null,
    durationSeconds: null,
    thumbnail: null,
    heights: [],
    qualities: [],
    hasAudio: false,
    audio: null,
    subtitles: [],
    suggestedName: name,
    file: probed.file,
  };
};

/** A content type that is a web page, not a file. */
const WEB_PAGE = /^(text\/html|application\/xhtml\+xml)$/;

/** yt-dlp's reason when no extractor knows the address. */
const UNSUPPORTED = /Unsupported URL/i;

/** How one lookup ended. */
type Outcome =
  | { readonly kind: "answer"; readonly output: string }
  | { readonly kind: "failure"; readonly failure: LookupFailed };

/** A running lookup. */
interface Running {
  readonly done: Promise<Outcome>;
  /** Kills it, if it still runs, waits for it, and removes what it kept. */
  stop(): Promise<void>;
}

/**
 * Reads a stream to its end, unless it grows past `max` bytes.
 *
 * @returns The text, or `null` when it was too large.
 */
const readCapped = async (
  stream: ReadableStream<Uint8Array>,
  max: number,
  onTooLarge: () => void,
): Promise<string | null> => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > max) {
      onTooLarge();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

/**
 * Where lookups keep their own folders: in yt-dlp's cache, under the data
 * folder, so every lookup belongs to its server (and a test run to its folder).
 * yt-dlp names its own entries there by site; this name is not one of them.
 */
export const lookupsFolder = (options: YtdlpOptions): string =>
  join(options.cacheDir, "hoard-lookups");

/** Starts yt-dlp for one lookup, in a folder of its own that `stop` removes. */
const start = (
  options: YtdlpOptions,
  proxy: GuardProxy,
  request: LookupInput,
  maxOutput: number,
): Running => {
  mkdirSync(lookupsFolder(options), { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(lookupsFolder(options), "lookup-"));
  let killGroup = () => {};
  const session = proxy.open(() => killGroup());
  const proxyUrl = new URL(session.url);
  proxyUrl.username = session.user;
  proxyUrl.password = session.password;

  let cookies: number | null = null;
  let config: number | null = null;
  let child: Bun.Subprocess<Blob, "pipe", "pipe">;
  try {
    cookies = openCookieFile(request.cookies);
    config = openPrivateFile(configFile(request, proxyUrl.href.replace(/\/$/, "")));
    child = Bun.spawn([...lookupArguments(options, cookies !== null)], {
      stdio: [new Blob([`${request.url}\n`]), "pipe", "pipe", cookies ?? "ignore", config],
      cwd: folder,
      // QuickJS writes each script it runs to a temporary file: here, a private one.
      env: { ...childEnvironment(), HOME: folder, TMPDIR: folder },
      // Its own process group, so a stop reaches what it started too.
      detached: true,
    });
  } catch (error) {
    session.close();
    rmSync(folder, { recursive: true, force: true });
    throw error;
  } finally {
    // The child has its own copies of the descriptors.
    if (cookies !== null) closeSync(cookies);
    if (config !== null) closeSync(config);
  }
  // A lookup keeps nothing, so it is killed, not asked to stop.
  killGroup = () => signalGroup(child, "SIGKILL");
  if (session.refusal() !== null) killGroup();

  let tooLarge = false;
  let lastError: string | null = null;
  const done = (async (): Promise<Outcome> => {
    const reading = Promise.all([
      readCapped(child.stdout, maxOutput, () => {
        tooLarge = true;
        killGroup();
      }),
      eachLine(child.stderr, (line) => {
        // The session's password must never reach the answer, however yt-dlp quotes it.
        lastError = errorReason(line.replaceAll(session.password, "…")) ?? lastError;
      }),
    ]);
    const status = await child.exited;
    // What yt-dlp started (QuickJS) must not outlive it, nor hold its output open.
    killGroup();
    const [output] = await reading;
    const refusal = session.refusal();
    const fail = (kind: LookupFailed["kind"], reason: string): Outcome => ({
      kind: "failure",
      failure: new LookupFailed({ kind, reason }),
    });
    if (refusal !== null) return fail("failed", refusal);
    if (tooLarge) return fail("failed", "yt-dlp's answer about this page is too large");
    // Refused as a download refuses it, with the same words.
    if (status === EXIT_FILTERED) return fail("failed", FILTER_REFUSED);
    if (status !== 0 || output === null) {
      const reason = lastError ?? session.unreachable() ?? `yt-dlp failed with status ${status}`;
      return fail(UNSUPPORTED.test(reason) ? "unsupported" : "failed", reason);
    }
    return { kind: "answer", output };
  })();

  return {
    done,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) killGroup();
      await child.exited;
      await done.catch(() => null);
      session.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
};

/** What a lookup sends to the site, checked. */
type LookupInput = Pick<ResolveRequest, "url" | "cookies"> & {
  readonly referer: string | null;
  readonly userAgent: string | null;
  /** Sent too, for media a plugin found. */
  readonly headers?: Readonly<Record<string, string>>;
};

/** What a lookup found, and the request that led to it: another one than asked when a plugin helped. */
interface Found {
  readonly found: Resolved;
  readonly input: LookupInput;
}

/** No plugins. */
const NO_SITES: Sites = { claims: () => false, find: () => Effect.succeed(null) };

/** What may be given to {@link makePageLookup} besides what it needs. */
export interface LookupExtras {
  readonly bounds?: LookupBounds;
  readonly probeMs?: number;
  /** The plugins; none when left out. */
  readonly sites?: Sites;
}

/** The limits of {@link LOOKUP_LIMITS} that tests shorten. */
export interface LookupBounds {
  readonly timeoutSeconds: number;
  readonly concurrent: number;
  readonly outputBytes: number;
}

/**
 * {@link PageLookup} over yt-dlp, behind the guard proxy. At most
 * {@link LOOKUP_LIMITS} previews run at once, besides the jobs' own lookups;
 * each is stopped after its time.
 */
export const makePageLookup = (
  options: YtdlpSource,
  proxy: GuardProxy,
  guard: HostGuard["Service"],
  {
    bounds = LOOKUP_LIMITS,
    probeMs = LOOKUP_LIMITS.probeSeconds * 1000,
    sites = NO_SITES,
  }: LookupExtras = {},
): PageLookup["Service"] => {
  const settings = currentOptions(options).pipe(Effect.map(absoluteOptions));
  let swept = false;

  /**
   * Only this server's lookups use their folder: what a stopped server left
   * there is of no use. Removed before the first lookup, when the options are known.
   */
  const sweep = (current: YtdlpOptions) => {
    if (swept) return;
    swept = true;
    rmSync(lookupsFolder(current), { recursive: true, force: true });
  };
  let running = 0;

  /** Holds one of the lookup slots, or fails at once when none is free. */
  const slot = Effect.acquireRelease(
    Effect.suspend(() => {
      if (running >= bounds.concurrent) {
        return Effect.fail(new LookupBusy({ limit: bounds.concurrent }));
      }
      running += 1;
      return Effect.void;
    }),
    () => Effect.sync(() => void (running -= 1)),
  );

  /** Lookups that ran out of time, which a job may still download as a file. */
  const timedOut = new WeakSet<LookupFailed>();

  const run = (input: LookupInput) =>
    Effect.acquireUseRelease(
      // The programs as they are now, as for a download.
      settings.pipe(
        Effect.flatMap((current) =>
          Effect.try({
            try: () => {
              sweep(current);
              return start(current, proxy, input, bounds.outputBytes);
            },
            catch: () =>
              new LookupFailed({
                kind: "unavailable",
                reason: "yt-dlp could not be started; the Tools page says why",
              }),
          }),
        ),
      ),
      (lookup) => Effect.promise(() => lookup.done),
      (lookup) => Effect.promise(() => lookup.stop()),
    ).pipe(
      Effect.timeoutOrElse({
        duration: `${bounds.timeoutSeconds} seconds`,
        orElse: () =>
          Effect.suspend(() => {
            const failure = new LookupFailed({
              kind: "failed",
              reason: `The page took longer than ${bounds.timeoutSeconds} seconds to look up`,
            });
            timedOut.add(failure);
            return Effect.fail(failure);
          }),
      }),
    );

  /** yt-dlp's answer about an address, summarized. */
  const ytdlpAnswer = (input: LookupInput) =>
    Effect.gen(function* () {
      const outcome = yield* run(input);
      if (outcome.kind === "failure") return yield* outcome.failure;
      const info = yield* Effect.try({
        try: (): unknown => JSON.parse(outcome.output),
        catch: () =>
          new LookupFailed({ kind: "failed", reason: "yt-dlp's answer could not be read" }),
      });
      const summary = summarize(info, input.url);
      return summary instanceof LookupFailed ? yield* summary : summary;
    });

  /**
   * What the media a plugin found is. A stream is always yt-dlp's, and named by
   * the plugin: its own address says nothing. A failure is never taken to mean
   * a file, or its playlist would be saved as one.
   */
  const mediaAnswer = (media: SiteMedia): Effect.Effect<Resolved, LookupFailed> => {
    const name = media.fileName ?? "";
    if (media.kind === "file") {
      const unknown: Probed = {
        file: {
          host: new URL(media.url).hostname,
          sizeBytes: null,
          contentType: null,
          resumable: null,
        },
        fileName: name,
      };
      return Effect.succeed({ ...fileAnswer(media.url, unknown), file: null });
    }
    return ytdlpAnswer(media).pipe(
      Effect.mapBoth({
        onSuccess: (found): Resolved => ({
          ...found,
          engine: "ytdlp",
          title: name,
          suggestedName: name === "" ? "" : `${name}.mp4`,
          file: null,
        }),
        onFailure: ({ reason }) =>
          new LookupFailed({ kind: "failed", reason: `${media.plugin}: ${reason}` }),
      }),
    );
  };

  /** The address checked, then what it is. */
  const lookUp = (request: ResolveRequest) =>
    Effect.gen(function* () {
      const url = yield* checkAddress(request);
      const verdict = yield* Effect.promise(() => guard.check(url.hostname));
      if (verdict.status !== "allowed") return yield* new UrlRefused({ reason: verdict.reason });
      // A fragment is never sent; the referer only as an origin, as for a job.
      url.hash = "";
      const input: LookupInput = {
        url: url.href,
        referer: originOnly(request.referer),
        userAgent: request.userAgent ?? null,
        cookies: request.cookies,
      };
      const answer: Effect.Effect<Found, LookupFailed> = Effect.gen(function* () {
        const media = yield* sites
          .find(input)
          .pipe(Effect.mapError(({ reason }) => new LookupFailed({ kind: "failed", reason })));
        return media === null
          ? { input, found: yield* ytdlpAnswer(input) }
          : { input: media, found: yield* mediaAnswer(media) };
      });
      return { input, answer };
    });

  /** What a probe of the address finds, as the download would send it. */
  const probe = (input: LookupInput) => Effect.promise(() => probeFile(proxy, input, probeMs));

  /** A file's answer with what its probe found; a page's as it is. */
  const probedFile = (found: Resolved, input: LookupInput): Effect.Effect<Resolved> => {
    if (found.engine !== "aria2") return Effect.succeed(found);
    // The server's name first, then the address's, then yt-dlp's.
    return probe(input).pipe(
      Effect.map((probed) => fileAnswer(input.url, probed, found.suggestedName)),
    );
  };

  /**
   * What a job downloads when the lookup ran out of time: the file, when a
   * probe shows one. A web page, or an address that says nothing, stays a
   * failure, so a slow video page is never saved as its HTML.
   */
  const fileDespite = (failure: LookupFailed, input: LookupInput) =>
    !timedOut.has(failure)
      ? Effect.fail(failure)
      : probe(input).pipe(
          Effect.flatMap((probed) => {
            const type = probed.file.contentType?.toLowerCase() ?? null;
            return type === null || WEB_PAGE.test(type)
              ? Effect.fail(failure)
              : Effect.succeed(fileAnswer(input.url, probed));
          }),
        );

  return {
    claims: sites.claims,
    // For a job, which already holds a download slot: not one of the preview's lookups.
    resolve: (request) =>
      lookUp(request).pipe(
        Effect.flatMap(({ input, answer }) =>
          answer.pipe(
            Effect.map(({ found }) => found),
            Effect.catchTag("LookupFailed", (failure) => fileDespite(failure, input)),
          ),
        ),
      ),
    inspect: (request) =>
      lookUp(request).pipe(
        Effect.flatMap(({ input, answer }) => {
          const whole = answer.pipe(
            Effect.flatMap(({ found, input: asked }) => probedFile(found, asked)),
            // Not a page yt-dlp knows, or no yt-dlp: a file, as an `auto` job takes it.
            Effect.catchTag("LookupFailed", (failure) =>
              failure.kind === "unsupported" || failure.kind === "unavailable"
                ? probe(input).pipe(Effect.map((probed) => fileAnswer(input.url, probed)))
                : Effect.fail(failure),
            ),
          );
          // The slot is held until the probe is over too: it is part of the preview.
          return Effect.scoped(slot.pipe(Effect.andThen(whole)));
        }),
      ),
  };
};
