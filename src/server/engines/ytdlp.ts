/** The yt-dlp engine: one yt-dlp process per job, for pages of streaming sites, behind the guard proxy. */
import { closeSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { Effect, Queue, Stream } from "effect";

import { DEFAULT_MEDIA, type Media } from "../../domain/Job.ts";
import { withoutMediaExtension } from "../../domain/mediaName.ts";
import { sanitizeFileName } from "../jobs/fileName.ts";
import type { JsRuntime, ToolPaths } from "../ports/ToolPaths.ts";
import {
  type DownloadEngine,
  EngineError,
  type EnginePhase,
  type EngineProgress,
  type EngineRequest,
  type Note,
  ResumableFailure,
} from "../ports/DownloadEngine.ts";
import { childEnvironment } from "./aria2.ts";
import { openCookieFile, openPrivateFile } from "./cookieFile.ts";
import { type Disguise, removeDisguise, UNFINISHED } from "./disguise.ts";
import type { GuardProxy } from "./guardProxy.ts";
import {
  isComplete,
  markComplete,
  publishStaged,
  removeJobFiles,
  stagingDirectory,
} from "./partialFiles.ts";

/** Where the yt-dlp engine finds its programs and keeps its cache. */
export interface YtdlpOptions {
  readonly ytdlpPath: string;
  /** The ffmpeg program, with ffprobe beside it, for merging and extracting. */
  readonly ffmpegPath: string;
  /**
   * The runtime that runs YouTube's challenge code: QuickJS-NG's `qjs`, or
   * Deno when chosen on the Tools page; `null` runs none.
   */
  readonly jsRuntime: JsRuntime | null;
  /** yt-dlp's cache (site player code, solved challenges), shared by all jobs. */
  readonly cacheDir: string;
}

/**
 * The options as each spawn finds them: fixed, or asked of {@link ToolPaths}
 * every time, so an update from the Tools page or a new EJS choice applies to
 * the next download or lookup without a restart.
 */
export type YtdlpSource = YtdlpOptions | Effect.Effect<YtdlpOptions>;

/** The options for one spawn, from either kind of {@link YtdlpSource}. */
export const currentOptions = (source: YtdlpSource): Effect.Effect<YtdlpOptions> =>
  Effect.isEffect(source) ? source : Effect.succeed(source);

/**
 * The options asked of {@link ToolPaths} at each spawn: the active copies'
 * versioned paths and the chosen EJS runtime.
 *
 * @param paths - Where each program is now.
 * @param cacheDir - yt-dlp's cache folder.
 */
export const ytdlpFromToolPaths = (
  paths: ToolPaths["Service"],
  cacheDir: string,
): Effect.Effect<YtdlpOptions> =>
  Effect.all({
    ytdlpPath: paths.path("ytdlp"),
    ffmpegPath: paths.path("ffmpeg"),
    jsRuntime: paths.jsRuntime,
  }).pipe(Effect.map((programs) => ({ ...programs, cacheDir })));

/** How long yt-dlp gets to stop, keeping its partial files, before it is killed. */
const STOP_TIMEOUT_MS = 10_000;

/** yt-dlp's exit status when `--break-match-filters` refused the page: a live stream or a clip. */
export const EXIT_FILTERED = 101;

/** Why such a page is refused. */
export const FILTER_REFUSED = "Live streams and clips can't be downloaded yet";

/**
 * Pages yt-dlp would hand to ffmpeg whatever `--downloader` says, with the
 * cookies and request headers on ffmpeg's command line: live streams, and
 * clips (a section of a video, such as YouTube's). They are refused before
 * anything is fetched.
 */
export const REFUSED_PAGES = "!is_live & !section_start & !section_end";

/** Longest failure reason kept from yt-dlp's own output. */
const MAX_REASON = 300;

/** The start of each line Hoard asks yt-dlp to print, one field per tab after it. */
const PLAN = "hoard-plan";
const DOWNLOAD = "hoard-dl";
const POSTPROCESS = "hoard-pp";

/**
 * The folders of a job's staging folder: `out` gets only the finished file,
 * `parts` the partial downloads that a resume continues, `tmp` yt-dlp's and
 * QuickJS's own temporary files.
 */
export const workFolders = (staging: string) => ({
  out: join(staging, "out"),
  parts: join(staging, "parts"),
  tmp: join(staging, "tmp"),
});

/** The tallest cap at which a video is MP4 by the owner's rule: H.264 and AAC exist up to there. */
const MP4_HEIGHT = 1080;

/**
 * yt-dlp's options for the subtitles a video takes, embedded into it. The
 * files are deleted once embedded, so only the video lands in `out`.
 *
 * yt-dlp picks the container from the subtitles too, and the WebVTT that sites
 * serve makes it pick MKV. Up to {@link MP4_HEIGHT} the video and sound are
 * MP4's own, so the MKV is remuxed into MP4 and the subtitles become MP4's
 * mov_text (checked with the real ffmpeg). With no cap or a taller one, the
 * MKV stays: the video may be VP9 or AV1, and the subtitles keep their styling.
 */
export const subtitleArguments = (media: Media): ReadonlyArray<string> => {
  const chosen = media.kind === "video" ? (media.subtitles ?? []) : [];
  if (chosen.length === 0) return [];
  const langs = [...new Set(chosen.map(({ lang }) => lang))];
  return [
    ...(chosen.some(({ auto }) => !auto) ? ["--write-subs"] : []),
    ...(chosen.some(({ auto }) => auto) ? ["--write-auto-subs"] : []),
    "--sub-langs",
    langs.join(","),
    "--sub-format",
    "ass/srt/best",
    "--embed-subs",
    "--compat-options",
    "no-keep-subs",
    ...(media.maxHeight !== null && media.maxHeight <= MP4_HEIGHT
      ? ["--remux-video", "mkv>mp4"]
      : []),
  ];
};

/**
 * What ffmpeg may take a video job's files for: every container and codec
 * yt-dlp downloads, its subtitles and its own notes, but no pictures. Without
 * it, a stream disguised as PNG or JPEG becomes a "video" of those pictures,
 * and the real one is lost. Refused, it fails, and the disguise is removed.
 */
const READABLE = [
  "mp4,matroska,mpegts,mpeg,mpegvideo,flv,live_flv,avi,asf,rm,mxf,nut,ivf,dv,gif",
  "h264,hevc,vvc,av1,obu,m4v,h263,vc1",
  "aac,loas,mp3,ogg,flac,wav,w64,aiff,caf,amr,ac3,eac3,ac4,dts,dtshd,truehd,mlp,tta,wv,ape,au",
  "webvtt,srt,ass,lrc,microdvd,subviewer,sami,mpl2,ffmetadata,concat",
].join(",");

/**
 * {@link READABLE} for each step that reads a video job's files. yt-dlp takes
 * options for ffmpeg's input by step only: named for all of them, they are ignored.
 */
const refusePictures: ReadonlyArray<string> = [
  "Merger",
  "FixupM3u8",
  "EmbedSubtitle",
  "VideoRemuxer",
  "Metadata",
].flatMap((step) => ["--postprocessor-args", `${step}+ffmpeg_i:-format_whitelist ${READABLE}`]);

/**
 * yt-dlp's format options for what a job takes. Video takes the highest height
 * allowed, H.264 and AAC first, so it plays everywhere and merges into MP4;
 * where a site has no H.264 at that height (YouTube above 1080p is VP9 or
 * AV1) the parts merge into MKV. Audio takes the sound as the site serves it,
 * M4A first, without re-encoding, with cover art and tags.
 */
export const formatArguments = (media: Media): ReadonlyArray<string> =>
  media.kind === "audio"
    ? ["-f", "ba[ext=m4a]/ba/b", "-x", "--embed-thumbnail", "--embed-metadata"]
    : [
        "-f",
        "bv*+ba/b",
        // A height is a preference: when nothing is that small, the smallest above it.
        "-S",
        `${media.maxHeight === null ? "res" : `res:${media.maxHeight}`},vcodec:h264,acodec:aac`,
        "--merge-output-format",
        "mp4/mkv",
        "--embed-metadata",
        ...refusePictures,
        ...subtitleArguments(media),
      ];

/**
 * The output template: the user's name without its media extension, or the
 * page's title, then the extension yt-dlp ends with. `%` is yt-dlp's field marker,
 * and a leading `./` keeps a name such as `thumbnail:x` from reading as
 * yt-dlp's `TYPE:` prefix, which would set another file's template instead.
 */
export const outputTemplate = (fileName: string | null): string => {
  if (fileName === null) return "./%(title).180B.%(ext)s";
  return `./${withoutMediaExtension(fileName).replaceAll("%", "%%")}.%(ext)s`;
};

/** A value for yt-dlp's config file, quoted as its shell-like parser reads it. */
const quoted = (value: string): string => {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("Control character in a yt-dlp option");
  return `'${value.replaceAll("'", `'\\''`)}'`;
};

/**
 * The options that must not be on the command line, where every local user can
 * read them: the proxy with its session password, the referer, the user agent
 * and the headers a plugin asked for.
 */
export const configFile = (
  request: Pick<EngineRequest, "referer" | "userAgent" | "headers">,
  proxyUrl: string,
): string =>
  [
    `--proxy ${quoted(proxyUrl)}`,
    ...(request.referer ? [`--referer ${quoted(request.referer)}`] : []),
    ...(request.userAgent ? [`--user-agent ${quoted(request.userAgent)}`] : []),
    ...Object.entries(request.headers ?? {}).map(
      ([name, value]) => `--add-header ${quoted(`${name}:${value}`)}`,
    ),
    "",
  ].join("\n");

/**
 * The options with every path absolute: yt-dlp runs inside a folder of its
 * own, so a relative path must not stay one. A bare name is looked up on the PATH.
 */
export const absoluteOptions = (options: YtdlpOptions): YtdlpOptions => {
  const absolute = (path: string) => (path.includes("/") ? resolve(path) : path);
  return {
    ytdlpPath: absolute(options.ytdlpPath),
    ffmpegPath: absolute(options.ffmpegPath),
    jsRuntime:
      options.jsRuntime === null
        ? null
        : { engine: options.jsRuntime.engine, path: absolute(options.jsRuntime.path) },
    cacheDir: resolve(options.cacheDir),
  };
};

/** The options every run of yt-dlp starts with: only what Hoard sets applies, and it runs only Hoard's programs. */
export const baseArguments = (
  options: YtdlpOptions,
  hasCookies: boolean,
): ReadonlyArray<string> => [
  options.ytdlpPath,
  // No config, plugin or update of its own: only what is set here applies.
  "--ignore-config",
  "--no-plugin-dirs",
  "--no-update",
  "--config-locations",
  "/dev/fd/4",
  ...(hasCookies ? ["--cookies", "/dev/fd/3"] : []),
  "--no-playlist",
  // Refused before anything is fetched, for a download and a lookup alike.
  "--break-match-filters",
  REFUSED_PAGES,
  "--color",
  "never",
  "--no-js-runtimes",
  ...(options.jsRuntime === null
    ? []
    : ["--js-runtimes", `${options.jsRuntime.engine}:${options.jsRuntime.path}`]),
  "--ffmpeg-location",
  options.ffmpegPath,
  "--cache-dir",
  options.cacheDir,
];

/** Everything yt-dlp is run with, but the config and cookie files and the address, given on other streams. */
export const ytdlpArguments = (
  options: YtdlpOptions,
  request: EngineRequest,
  staging: string,
  hasCookies: boolean,
): ReadonlyArray<string> => {
  const { out, parts } = workFolders(staging);
  const tab = "\t";
  return [
    ...baseArguments(options, hasCookies),
    "--newline",
    "--no-mtime",
    // yt-dlp's own downloader for every protocol it has one for (http, HLS,
    // DASH), so those transfers go through the proxy and keep the cookies off
    // any command line; the pages it would hand to ffmpeg are refused above.
    "--downloader",
    "native",
    "--abort-on-unavailable-fragments",
    "-P",
    `home:${out}`,
    "-P",
    `temp:${parts}`,
    "-o",
    outputTemplate(request.fileName),
    ...formatArguments(request.media ?? DEFAULT_MEDIA),
    ...(request.speedLimit === null ? [] : ["--limit-rate", String(request.speedLimit)]),
    // `--print` silences progress and only looks things up, unless told otherwise.
    "--no-simulate",
    "--progress",
    "--progress-delta",
    "1",
    "--print",
    `before_dl:${PLAN}${tab}%(filename)j${tab}%(filesize,filesize_approx)j${tab}%(requested_formats.:.filesize)j${tab}%(requested_formats.:.filesize_approx)j`,
    "--progress-template",
    `download:${DOWNLOAD}${tab}%(progress.status)j${tab}%(progress.downloaded_bytes)j${tab}%(progress.total_bytes,progress.total_bytes_estimate)j${tab}%(progress.speed)j${tab}%(info.format_id)j`,
    "--progress-template",
    `postprocess:${POSTPROCESS}${tab}%(progress.status)j${tab}%(progress.postprocessor)j`,
    // The address on stdin, never as an argument that could read as an option.
    "--batch-file",
    "-",
  ];
};

/** One field of a printed line: JSON, or yt-dlp's `NA` for a field it does not have. */
const field = (text: string | undefined): unknown => {
  if (text === undefined || text === "NA") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const stringOf = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The sum of the numbers, `null` unless every one is known. */
const sumOf = (values: unknown): number | null => {
  if (!Array.isArray(values) || values.length === 0) return null;
  const numbers = values.map(numberOf);
  return numbers.every((n) => n !== null) ? numbers.reduce((a, b) => a + b, 0) : null;
};

/**
 * Follows yt-dlp's printed lines and turns them into snapshots of the job.
 * Video and sound may be separate downloads, one after the other: the bytes
 * of finished ones are added to the one in progress, and the size is the sum
 * of all of them when the plan gives it, else what is known so far.
 */
export class Readout {
  private phase: EnginePhase = "resolving";
  private fileName: string | null;
  private planned: number | null = null;
  private readonly finished = new Map<string, number>();
  private current = { format: "", done: 0, total: null as number | null, speed: 0 };

  /** @param fileName - The user's name for the file, shown until yt-dlp names it. */
  constructor(fileName: string | null) {
    this.fileName = fileName;
  }

  /** Where yt-dlp is by its lines so far. */
  get currentPhase(): EnginePhase {
    return this.phase;
  }

  /** The snapshot after `line`, or `null` when the line is not one of Hoard's. */
  read(line: string): EngineProgress | null {
    const [kind, ...fields] = line.split("\t");
    if (kind === PLAN) {
      const [file, size, sizes, approximate] = fields.map(field);
      const name = stringOf(file);
      if (name !== null && this.fileName === null) this.fileName = sanitizeFileName(basename(name));
      this.planned = sumOf(sizes) ?? sumOf(approximate) ?? numberOf(size);
    } else if (kind === DOWNLOAD) {
      const [status, done, total, speed, format] = fields.map(field);
      this.phase = "downloading";
      this.current = {
        format: stringOf(format) ?? "",
        done: numberOf(done) ?? 0,
        total: numberOf(total),
        speed: numberOf(speed) ?? 0,
      };
      if (status === "finished") {
        this.finished.set(this.current.format, this.current.total ?? this.current.done);
        this.current = { format: "", done: 0, total: null, speed: 0 };
      }
    } else if (kind === POSTPROCESS) {
      if (field(fields[0]) === "started") this.phase = "post-processing";
    } else {
      return null;
    }
    return this.snapshot();
  }

  private snapshot(): EngineProgress {
    const before = [...this.finished.values()].reduce((a, b) => a + b, 0);
    const known = this.current.total === null ? null : before + this.current.total;
    return {
      phase: this.phase,
      fileName: this.fileName,
      sizeBytes: this.planned ?? known ?? (this.finished.size > 0 ? before : null),
      doneBytes: before + this.current.done,
      speedBps: this.phase === "downloading" ? Math.round(this.current.speed) : 0,
    };
  }
}

/**
 * What a line of yt-dlp's says after `prefix`, to show: with credentials and
 * query strings cut from addresses (the proxy's password, or a site's
 * tokens), at most {@link MAX_REASON} characters. `null` for any other line.
 */
const messageAfter = (prefix: RegExp, line: string): string | null => {
  const match = prefix.exec(line.trim().replace(/\/\/[^\s/@]+@/g, "//"));
  if (!match?.[1]) return null;
  // Up to the next blank, but punctuation that ends the address stays.
  const text = match[1]
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*?(?=[:;,.)]?(?:\s|$))/g, "$1")
    // `[site] id: message`: an id made of a whole token would leave no room for the message.
    .replace(/^(\[[^\]]+\] )(?!https?:)\S{41,}: /, "$1");
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text;
};

/** An `ERROR:` line of yt-dlp's as a reason to show; `null` for any other line. */
export const errorReason = (line: string): string | null => messageAfter(/^ERROR:\s*(.+)$/, line);

/** A `WARNING:` line of yt-dlp's for the job's log; `null` for any other line. */
export const warningText = (line: string): string | null => messageAfter(/^WARNING:\s*(.+)$/, line);

/** yt-dlp's own words when it stops for SIGINT. */
const INTERRUPTED = "Interrupted by user";

/** How one yt-dlp process ended. */
interface Outcome {
  /** `null` when the file is complete. */
  readonly failure: string | null;
  /** It was stopped by a signal, not by a failure of its own. */
  readonly signalled: boolean;
  /**
   * What it has is worth keeping: it failed in post-processing, after the
   * media had arrived, an earlier attempt left whole files, or it left
   * partial ones and this attempt was refused before it fetched anything.
   */
  readonly resumable: boolean;
}

/** yt-dlp's words for a failed post-processor, such as a merge that ffmpeg could not do. */
const POSTPROCESSING = /^Postprocessing:/;

/** Why a job fails whose site sent pictures with no video behind them. */
const ONLY_PICTURES = "The site sent pictures instead of a video";

/** Whether an earlier attempt left partial or finished media in the staging folder. */
const hasStagedMedia = (folders: ReturnType<typeof workFolders>): boolean =>
  [folders.parts, folders.out].some((folder) => {
    try {
      return readdirSync(folder).length > 0;
    } catch {
      return false;
    }
  });

/** Whether an earlier attempt left media that had arrived whole, so only processing may be left. */
const hasWholeMedia = ({ parts }: ReturnType<typeof workFolders>): boolean => {
  try {
    return readdirSync(parts).some((name) => !UNFINISHED.test(name));
  } catch {
    return false;
  }
};

/** A running yt-dlp process. */
interface Transfer {
  readonly done: Promise<Outcome>;
  /** Stops it, keeping its partial files, and waits; how it ended, `null` if unknown. */
  stop(): Promise<Outcome | null>;
}

/** Sends `signal` to the process group yt-dlp leads, so ffmpeg and QuickJS stop too. */
export const signalGroup = (child: Bun.Subprocess, signal: NodeJS.Signals): void => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is gone already.
  }
};

/** Reads a stream line by line until it ends. */
export const eachLine = async (
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> => {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  }
  if (pending !== "") onLine(pending);
};

/** Starts one yt-dlp process for one job. */
const launch = (
  options: YtdlpOptions,
  proxy: GuardProxy,
  request: EngineRequest,
  onProgress: (progress: EngineProgress) => void,
  note: Note,
): Transfer => {
  const staging = stagingDirectory(request.directory, request.jobId);
  const folders = workFolders(staging);
  for (const folder of [staging, folders.out, folders.parts]) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
  // Temporary files of an earlier run are of no use; partial downloads are.
  rmSync(folders.tmp, { recursive: true, force: true });
  const staged = hasStagedMedia(folders);
  const whole = hasWholeMedia(folders);
  mkdirSync(folders.tmp, { mode: 0o700 });

  let stopGroup = () => {};
  const session = proxy.open(() => stopGroup());
  const proxyUrl = new URL(session.url);
  proxyUrl.username = session.user;
  proxyUrl.password = session.password;

  let cookies: number | null = null;
  let config: number | null = null;
  let child: Bun.Subprocess<Blob, "pipe", "pipe">;
  try {
    cookies = openCookieFile(request.cookies);
    config = openPrivateFile(configFile(request, proxyUrl.href.replace(/\/$/, "")));
    child = Bun.spawn([...ytdlpArguments(options, request, staging, cookies !== null)], {
      stdio: [
        new Blob([`${new URL(request.url).href}\n`]),
        "pipe",
        "pipe",
        cookies ?? "ignore",
        config,
      ],
      cwd: folders.tmp,
      env: { ...childEnvironment(), HOME: folders.tmp, TMPDIR: folders.tmp },
      // Its own process group: a terminal's Ctrl+C reaches the server only,
      // and a stop reaches yt-dlp and everything it started.
      detached: true,
    });
  } catch (error) {
    session.close();
    throw error;
  } finally {
    // The child has its own copies of the descriptors.
    if (cookies !== null) closeSync(cookies);
    if (config !== null) closeSync(config);
  }
  stopGroup = () => signalGroup(child, "SIGINT");
  if (session.refusal() !== null) stopGroup();

  const readout = new Readout(request.fileName);
  let lastError: string | null = null;
  const onLine = (line: string) => {
    const progress = readout.read(line);
    if (progress !== null) return onProgress(progress);
    // The session's password must never reach a job's error or log, however yt-dlp quotes it.
    const safe = line.replaceAll(session.password, "…");
    lastError = errorReason(safe) ?? lastError;
    const warning = warningText(safe);
    if (warning !== null) note("warning", `yt-dlp: ${warning}`);
  };

  const done = (async (): Promise<Outcome> => {
    const reading = Promise.all([eachLine(child.stdout, onLine), eachLine(child.stderr, onLine)]);
    const status = await child.exited;
    // What yt-dlp started (ffmpeg, QuickJS) must not outlive it: such a helper
    // could still hold the staging folder, or the output open so this waits.
    signalGroup(child, "SIGKILL");
    await reading;
    const refusal = session.refusal();
    if (status === 0 && refusal === null) {
      return { failure: null, signalled: false, resumable: false };
    }
    if (status === EXIT_FILTERED && refusal === null) {
      // On a resume or a recovery, the earlier attempt's files stay for a later one.
      return { failure: FILTER_REFUSED, signalled: false, resumable: staged };
    }
    const signalled = refusal === null && (child.signalCode !== null || lastError === INTERRUPTED);
    return {
      failure:
        refusal ?? lastError ?? session.unreachable() ?? `yt-dlp failed with status ${status}`,
      signalled,
      resumable:
        !signalled &&
        // Media that is here outlives whatever this attempt met, such as a site that is down.
        (whole ||
          (refusal === null &&
            (readout.currentPhase === "post-processing" ||
              (lastError !== null && POSTPROCESSING.test(lastError))))),
    };
  })();

  return {
    done,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        signalGroup(child, "SIGINT");
        const forced = setTimeout(() => signalGroup(child, "SIGKILL"), STOP_TIMEOUT_MS);
        await child.exited;
        clearTimeout(forced);
      }
      // Helpers that outlived yt-dlp are stopped before the staging folder is let go.
      signalGroup(child, "SIGKILL");
      // The output is only reporting; a failure here must not fail the stop.
      const ended = await done.catch(() => null);
      session.close();
      return ended;
    },
  };
};

/**
 * {@link DownloadEngine} over yt-dlp. A missing or broken yt-dlp does not stop
 * the server: its jobs fail with the reason, and the Tools page shows it.
 */
export const makeYtdlpEngine = (
  options: YtdlpSource,
  proxy: GuardProxy,
): DownloadEngine["Service"] => {
  const settings = currentOptions(options).pipe(Effect.map(absoluteOptions));
  /** Finished transfers whose note could not be written; forgotten on restart. */
  const unnoted = new Set<string>();

  /** A failed note must not fail the transfer, which would delete the bytes. */
  const noteComplete = (request: EngineRequest) => {
    try {
      markComplete(stagingDirectory(request.directory, request.jobId));
    } catch {
      unnoted.add(request.jobId);
      console.warn(`Could not note that job ${request.jobId} has downloaded`);
    }
  };

  /** Runs yt-dlp to its end; interrupting stops it. A clean exit is noted as complete. */
  const attempt = (
    request: EngineRequest,
    onProgress: (progress: EngineProgress) => void,
    note: Note,
  ) => {
    let noted = false;
    const noteEnd = (ended: Outcome | null) => {
      if (ended?.failure !== null || noted) return;
      noted = true;
      noteComplete(request);
    };
    return Effect.acquireRelease(
      // The programs as they are now: an update meanwhile applies to this attempt.
      settings.pipe(
        Effect.flatMap((current) =>
          Effect.try({
            try: () => launch(current, proxy, request, onProgress, note),
            catch: () =>
              new EngineError({ reason: "yt-dlp could not be started; the Tools page says why" }),
          }),
        ),
      ),
      (started) => Effect.promise(async () => noteEnd(await started.stop())),
    ).pipe(
      Effect.flatMap((running) => Effect.promise(() => running.done)),
      Effect.tap((ended) => Effect.sync(() => noteEnd(ended))),
      // A yt-dlp that is missing for now is no reason to delete whole media either.
      Effect.catch((error) =>
        hasWholeMedia(workFolders(stagingDirectory(request.directory, request.jobId)))
          ? Effect.succeed<Outcome>({ failure: error.reason, signalled: false, resumable: true })
          : Effect.fail(error),
      ),
    );
  };

  /** Takes the disguise off what was downloaded; interrupting stops it before the folder is let go. */
  const undisguise = (request: EngineRequest) => {
    const { parts, tmp } = workFolders(stagingDirectory(request.directory, request.jobId));
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const stopping = new AbortController();
        const done = removeDisguise(parts, tmp, stopping.signal).catch((): Disguise => {
          // A full disk, for one: the job then fails with yt-dlp's own reason.
          if (!stopping.signal.aborted) {
            console.warn(`Could not look for a disguised video in job ${request.jobId}`);
          }
          return "none";
        });
        return { stopping, done };
      }),
      ({ done }) => Effect.promise(() => done),
      ({ stopping, done }) =>
        Effect.promise(async () => {
          stopping.abort();
          await done;
        }),
    );
  };

  /** Downloads, and processes once more when only a disguise was in the way. */
  const transfer = (
    request: EngineRequest,
    onProgress: (progress: EngineProgress) => void,
    note: Note,
  ) =>
    Effect.gen(function* () {
      const first = yield* attempt(request, onProgress, note);
      if (!first.resumable || !POSTPROCESSING.test(first.failure ?? "")) return first;
      const disguise = yield* undisguise(request);
      if (disguise === "picture") return { ...first, failure: ONLY_PICTURES };
      if (disguise !== "removed") return first;
      note("info", "The site disguised the video as pictures; that is taken off");
      // Nothing is downloaded again, so the first attempt's numbers stay.
      return yield* attempt(request, () => {}, note);
    });

  const download = (request: EngineRequest, note: Note) =>
    Stream.callback<EngineProgress, EngineError | ResumableFailure>(
      (queue) =>
        Effect.gen(function* () {
          // A pause cannot fall between yt-dlp's clean exit and the note about it.
          const outcome = yield* Effect.uninterruptibleMask((restore) =>
            restore(transfer(request, (progress) => Queue.offerUnsafe(queue, progress), note)),
          );
          if (outcome.failure === null) return yield* Queue.end(queue);
          // The server may be shutting down too: let it interrupt first, which
          // keeps the partial files, before this counts as a failed download.
          if (outcome.signalled) yield* Effect.sleep("2 seconds");
          if (outcome.resumable) return yield* new ResumableFailure({ reason: outcome.failure });
          return yield* new EngineError({ reason: outcome.failure });
        }),
      // Only the latest snapshot matters.
      { bufferSize: 1, strategy: "sliding" },
    );

  const publish: DownloadEngine["Service"]["publish"] = (request, folderFor) =>
    Effect.try({
      try: () => {
        const staging = stagingDirectory(request.directory, request.jobId);
        return publishStaged(staging, request.directory, folderFor, workFolders(staging).out);
      },
      catch: () => new EngineError({ reason: "Could not save the file to the download folder" }),
    });

  const completed = (request: EngineRequest) =>
    Effect.sync(
      () =>
        unnoted.has(request.jobId) ||
        isComplete(stagingDirectory(request.directory, request.jobId)),
    );

  const discard = (request: EngineRequest) =>
    Effect.sync(() => {
      removeJobFiles(stagingDirectory(request.directory, request.jobId));
      unnoted.delete(request.jobId);
    });

  return { download, completed, publish, discard };
};
