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
  return {
    engine: direct ? "aria2" : "ytdlp",
    title,
    durationSeconds:
      Predicate.isNumber(duration) && Number.isFinite(duration) && duration >= 0
        ? Math.round(duration)
        : null,
    thumbnail: webAddress(page["thumbnail"], LOOKUP_LIMITS.thumbnailLength),
    heights,
    // yt-dlp says `none` for a format without sound; a format it knows nothing about may have it.
    hasAudio: formats.length === 0 || formats.some((format) => format["acodec"] !== "none"),
    subtitles: offeredSubtitles(page).slice(0, LOOKUP_LIMITS.subtitles),
    suggestedName: (named === "" ? null : sanitizeFileName(named)) ?? "",
  };
};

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
};

/** The limits of {@link LOOKUP_LIMITS} that tests shorten. */
export interface LookupBounds {
  readonly timeoutSeconds: number;
  readonly concurrent: number;
  readonly outputBytes: number;
}

/**
 * {@link PageLookup} over yt-dlp, behind the guard proxy. At most
 * {@link LOOKUP_LIMITS} run at once; each is stopped after its time.
 */
export const makePageLookup = (
  options: YtdlpSource,
  proxy: GuardProxy,
  guard: HostGuard["Service"],
  bounds: LookupBounds = LOOKUP_LIMITS,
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
          Effect.fail(
            new LookupFailed({
              kind: "failed",
              reason: `The page took longer than ${bounds.timeoutSeconds} seconds to look up`,
            }),
          ),
      }),
    );

  return {
    resolve: (request) =>
      Effect.gen(function* () {
        const url = yield* checkAddress(request);
        const verdict = yield* Effect.promise(() => guard.check(url.hostname));
        if (verdict.status !== "allowed") return yield* new UrlRefused({ reason: verdict.reason });
        // A fragment is never sent; the referer only as an origin, as for a job.
        url.hash = "";
        const outcome = yield* Effect.scoped(
          slot.pipe(
            Effect.andThen(
              run({
                url: url.href,
                referer: originOnly(request.referer),
                userAgent: request.userAgent ?? null,
                cookies: request.cookies,
              }),
            ),
          ),
        );
        if (outcome.kind === "failure") return yield* outcome.failure;
        const info = yield* Effect.try({
          try: (): unknown => JSON.parse(outcome.output),
          catch: () =>
            new LookupFailed({ kind: "failed", reason: "yt-dlp's answer could not be read" }),
        });
        const summary = summarize(info, url.href);
        return summary instanceof LookupFailed ? yield* summary : summary;
      }),
  };
};
