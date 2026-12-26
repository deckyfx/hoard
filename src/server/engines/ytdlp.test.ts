import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Effect, Layer } from "effect";

import type { Job, JobState } from "../../domain/Job.ts";
import type { Lookup } from "../jobs/hostGuard.ts";
import { jobsLayerWith } from "../jobs/index.ts";
import {
  cookie,
  CREATOR,
  memoryCategories,
  memoryRepository,
  memorySettings,
  request,
  startJobs,
} from "../jobs/testKit.testing.ts";
import type { EngineRequest } from "../ports/DownloadEngine.ts";
import type { ToolPaths } from "../ports/ToolPaths.ts";
import { findTool, MEDIA_TOOLS } from "./fixture.testing.ts";
import {
  configFile,
  errorReason,
  warningText,
  formatArguments,
  outputTemplate,
  Readout,
  subtitleArguments,
  ytdlpArguments,
  type YtdlpOptions,
  currentOptions,
  ytdlpFromToolPaths,
} from "./ytdlp.ts";

setDefaultTimeout(90_000);

const { YTDLP, FFMPEG, QJS, FFPROBE, REAL } = MEDIA_TOOLS;

const OPTIONS: YtdlpOptions = {
  ytdlpPath: "/opt/hoard/tools/yt-dlp/yt-dlp",
  ffmpegPath: "/opt/hoard/tools/ffmpeg/bin/ffmpeg",
  jsRuntime: { engine: "quickjs", path: "/opt/hoard/tools/quickjs/qjs" },
  cacheDir: "/data/cache/yt-dlp",
};

const engineRequest = (fields: Partial<EngineRequest> = {}): EngineRequest => ({
  jobId: "job-1",
  url: "https://www.youtube.com/watch?v=abc",
  engine: "ytdlp",
  media: { kind: "video", maxHeight: null },
  directory: "/downloads",
  fileName: null,
  referer: null,
  userAgent: null,
  cookies: [],
  speedLimit: null,
  ...fields,
});

/** The options that keep ffmpeg from reading pictures, one for each step. */
const refusals = ["Merger", "FixupM3u8", "EmbedSubtitle", "VideoRemuxer", "Metadata"].flatMap(
  (step) => [
    "--postprocessor-args",
    expect.stringMatching(new RegExp(`^${step}\\+ffmpeg_i:-format_whitelist [a-z0-9_,]+$`)),
  ],
);

describe("yt-dlp's options", () => {
  test("video prefers H.264 and AAC at the height allowed, and merges into MP4 or else MKV", () => {
    expect(formatArguments({ kind: "video", maxHeight: null })).toEqual([
      "-f",
      "bv*+ba/b",
      "-S",
      "res,vcodec:h264,acodec:aac",
      "--merge-output-format",
      "mp4/mkv",
      "--embed-metadata",
      ...refusals,
    ]);
    expect(formatArguments({ kind: "video", maxHeight: 720 })).toContain(
      "res:720,vcodec:h264,acodec:aac",
    );
  });

  test("subtitles are embedded, MP4 up to 1080p and MKV above or at the best", () => {
    const en = { lang: "en", auto: false };
    const de = { lang: "de", auto: true };
    expect(formatArguments({ kind: "video", maxHeight: 720, subtitles: [en, de, en] })).toEqual([
      "-f",
      "bv*+ba/b",
      "-S",
      "res:720,vcodec:h264,acodec:aac",
      "--merge-output-format",
      "mp4/mkv",
      "--embed-metadata",
      ...refusals,
      "--write-subs",
      "--write-auto-subs",
      "--sub-langs",
      "en,de",
      "--sub-format",
      "ass/srt/best",
      "--embed-subs",
      "--compat-options",
      "no-keep-subs",
      "--remux-video",
      "mkv>mp4",
    ]);
    const best = subtitleArguments({ kind: "video", maxHeight: null, subtitles: [de] });
    expect(best).toContain("--write-auto-subs");
    expect(best).not.toContain("--write-subs");
    expect(best).not.toContain("--remux-video");
    expect(subtitleArguments({ kind: "video", maxHeight: 1440, subtitles: [en] })).not.toContain(
      "--remux-video",
    );
    // None asked for, or sound only: no subtitles at all.
    expect(subtitleArguments({ kind: "video", maxHeight: null, subtitles: [] })).toEqual([]);
    expect(subtitleArguments({ kind: "audio", maxHeight: null, subtitles: [en] })).toEqual([]);
  });

  test("ffmpeg may not take a video for pictures", () => {
    const [, formats = ""] = formatArguments({ kind: "video", maxHeight: null })
      .slice(-1)
      .flatMap((option) => option.split(" ").slice(-2));
    expect(formats.split(",")).toEqual(expect.arrayContaining(["mp4", "matroska", "mpegts"]));
    expect(formats).not.toMatch(/image|pipe|png|jpe?g|bmp|webp/);
  });

  test("audio takes the sound as served, M4A first, with cover art and tags", () => {
    expect(formatArguments({ kind: "audio", maxHeight: null })).toEqual([
      "-f",
      "ba[ext=m4a]/ba/b",
      "-x",
      "--embed-thumbnail",
      "--embed-metadata",
    ]);
  });

  test("the name is the user's, without its extension, or the page's title", () => {
    expect(outputTemplate(null)).toBe("./%(title).180B.%(ext)s");
    expect(outputTemplate("Concert 2026.mp4")).toBe("./Concert 2026.%(ext)s");
    // Only a media extension is one: a version is part of the name.
    expect(outputTemplate("release.v1")).toBe("./release.v1.%(ext)s");
    expect(outputTemplate("release.v1.mp4")).toBe("./release.v1.%(ext)s");
    expect(outputTemplate("100% live")).toBe("./100%% live.%(ext)s");
    expect(outputTemplate(".hidden")).toBe("./.hidden.%(ext)s");
    // Not yt-dlp's `thumbnail:` prefix, which would name the thumbnail instead.
    expect(outputTemplate("thumbnail: the movie")).toBe("./thumbnail: the movie.%(ext)s");
  });

  test("the proxy, referer and user agent are in the config file, quoted, never on the command line", () => {
    const config = configFile(
      engineRequest({ referer: "https://a.test/", userAgent: "Mozilla/5.0 (it's a test)" }),
      "http://hoard:secret-password@127.0.0.1:4000",
    );
    expect(config).toBe(
      "--proxy 'http://hoard:secret-password@127.0.0.1:4000'\n" +
        "--referer 'https://a.test/'\n" +
        "--user-agent 'Mozilla/5.0 (it'\\''s a test)'\n",
    );
    expect(() => configFile(engineRequest({ userAgent: "a\nb" }), "http://p")).toThrow();

    const args = ytdlpArguments(OPTIONS, engineRequest({ speedLimit: 1000 }), "/s", true);
    expect(args.join(" ")).not.toContain("secret");
    expect(args).toContain("/dev/fd/4");
    expect(args.slice(args.indexOf("--cookies"), args.indexOf("--cookies") + 2)).toEqual([
      "--cookies",
      "/dev/fd/3",
    ]);
    expect(args.slice(args.indexOf("--limit-rate"), args.indexOf("--limit-rate") + 2)).toEqual([
      "--limit-rate",
      "1000",
    ]);
    // The address comes on stdin, so it can never read as an option.
    expect(args.join(" ")).not.toContain("youtube.com");
    expect(args.slice(-2)).toEqual(["--batch-file", "-"]);
  });

  test("only Hoard's own programs run: no config, plugins, update or other JS runtime", () => {
    const args = ytdlpArguments(OPTIONS, engineRequest(), "/s", false);
    for (const option of ["--ignore-config", "--no-plugin-dirs", "--no-update", "--no-playlist"]) {
      expect(args).toContain(option);
    }
    const filters = args.indexOf("--break-match-filters");
    expect(args.slice(filters, filters + 2)).toEqual([
      "--break-match-filters",
      "!is_live & !section_start & !section_end",
    ]);
    expect(args).not.toContain("--cookies");
    const runtimes = args.indexOf("--no-js-runtimes");
    expect(args.slice(runtimes, runtimes + 3)).toEqual([
      "--no-js-runtimes",
      "--js-runtimes",
      "quickjs:/opt/hoard/tools/quickjs/qjs",
    ]);
    expect(args.slice(args.indexOf("--downloader"), args.indexOf("--downloader") + 2)).toEqual([
      "--downloader",
      "native",
    ]);
    expect(
      ytdlpArguments({ ...OPTIONS, jsRuntime: null }, engineRequest(), "/s", false),
    ).not.toContain("--js-runtimes");
    // Deno, when chosen on the Tools page.
    expect(
      ytdlpArguments(
        { ...OPTIONS, jsRuntime: { engine: "deno", path: "/data/tools/deno/v2.9.10/deno" } },
        engineRequest(),
        "/s",
        false,
      ),
    ).toContain("deno:/data/tools/deno/v2.9.10/deno");
  });

  test("come from ToolPaths at every spawn, so an update needs no restart", async () => {
    let quickjs = "/opt/hoard/tools/quickjs/qjs";
    const paths: ToolPaths["Service"] = {
      path: (id) =>
        Effect.sync(() => (id === "ytdlp" ? "/data/tools/yt-dlp/1/yt-dlp" : `/x/${id}`)),
      jsRuntime: Effect.sync(() => ({ engine: "quickjs" as const, path: quickjs })),
    };
    const source = ytdlpFromToolPaths(paths, "/data/cache/yt-dlp");
    expect(await Effect.runPromise(source)).toEqual({
      ytdlpPath: "/data/tools/yt-dlp/1/yt-dlp",
      ffmpegPath: "/x/ffmpeg",
      jsRuntime: { engine: "quickjs", path: "/opt/hoard/tools/quickjs/qjs" },
      cacheDir: "/data/cache/yt-dlp",
    });
    quickjs = "/data/tools/quickjs/v0.20.0/qjs";
    expect((await Effect.runPromise(currentOptions(source))).jsRuntime?.path).toBe(quickjs);
    // Fixed options stay as given.
    expect(await Effect.runPromise(currentOptions(OPTIONS))).toBe(OPTIONS);
  });
});

describe("yt-dlp's output", () => {
  const tab = (...fields: ReadonlyArray<string>) => fields.join("\t");

  test("follows the plan, then video and sound one after the other, then post-processing", () => {
    const readout = new Readout(null);
    expect(readout.read("[youtube] abc: Downloading webpage")).toBeNull();
    expect(
      readout.read(tab("hoard-plan", '"/s/out/My video.mp4"', "NA", "[1000, 200]", "[1100, 210]")),
    ).toEqual({
      phase: "resolving",
      fileName: "My video.mp4",
      sizeBytes: 1200,
      doneBytes: 0,
      speedBps: 0,
    });
    expect(readout.read(tab("hoard-dl", '"downloading"', "400", "1000", "250.5", '"137"'))).toEqual(
      {
        phase: "downloading",
        fileName: "My video.mp4",
        sizeBytes: 1200,
        doneBytes: 400,
        speedBps: 251,
      },
    );
    readout.read(tab("hoard-dl", '"finished"', "1000", "1000", "NA", '"137"'));
    expect(
      readout.read(tab("hoard-dl", '"downloading"', "50", "200", "100", '"140"')),
    ).toMatchObject({ doneBytes: 1050, sizeBytes: 1200 });
    readout.read(tab("hoard-dl", '"finished"', "200", "200", "NA", '"140"'));
    expect(readout.read(tab("hoard-pp", '"started"', '"Merger"'))).toEqual({
      phase: "post-processing",
      fileName: "My video.mp4",
      sizeBytes: 1200,
      doneBytes: 1200,
      speedBps: 0,
    });
  });

  test("without a planned size, the size is what is known so far", () => {
    const readout = new Readout("Mine.mp4");
    readout.read(tab("hoard-plan", '"/s/out/Title.mp4"', "NA", "[]", "[]"));
    expect(
      readout.read(tab("hoard-dl", '"downloading"', "10", "NA", "NA", '"hls-1"')),
    ).toMatchObject({ fileName: "Mine.mp4", sizeBytes: null, doneBytes: 10 });
    expect(
      readout.read(tab("hoard-dl", '"downloading"', "20", "900", "NA", '"hls-1"')),
    ).toMatchObject({ sizeBytes: 900, doneBytes: 20 });
  });

  test("an error line is the reason, without query strings, and not too long", () => {
    expect(
      errorReason(
        "ERROR: [generic] Unable to download https://cdn.test/v.mp4?token=secret#t: HTTP Error 404",
      ),
    ).toBe("[generic] Unable to download https://cdn.test/v.mp4: HTTP Error 404");
    expect(
      errorReason(
        "ERROR: Unable to connect to proxy http://hoard:secret-pw@127.0.0.1:4000/ (refused)",
      ),
    ).toBe("Unable to connect to proxy http://127.0.0.1:4000/ (refused)");
    // A site's id is kept, but not one so long that it hides what went wrong.
    expect(errorReason("ERROR: [site] abc123: Video unavailable")).toBe(
      "[site] abc123: Video unavailable",
    );
    expect(errorReason(`ERROR: [generic] ${"aB3_".repeat(100)}: HTTP Error 403: Forbidden`)).toBe(
      "[generic] HTTP Error 403: Forbidden",
    );
    expect(errorReason("WARNING: something")).toBeNull();
    // A warning goes to the job's log, cleaned the same way.
    expect(
      warningText(
        "WARNING: [x] http://user:secret@127.0.0.1:1/ gave https://a.test/v?token=abc; retrying",
      ),
    ).toBe("[x] http://127.0.0.1:1/ gave https://a.test/v; retrying");
    expect(warningText("ERROR: something")).toBeNull();
    expect(errorReason(`ERROR: ${"x".repeat(400)}`)?.length).toBe(300);
  });
});

/** Fake names, so that hosts differ although all of them are this machine. */
const ALLOWED = ["a.test", "b.test"];
const lookup: Lookup = async (host) => {
  if ([...ALLOWED, "private.test"].includes(host)) return ["127.0.0.1"];
  throw new Error("ENOTFOUND");
};

const root = mkdtempSync(join(tmpdir(), "hoard-ytdlp-"));
const media = join(root, "media");
const cleanups: Array<() => Promise<void>> = [];

/** What the media server was asked for: path, host, cookie, referer and user agent. */
interface Seen {
  readonly path: string;
  readonly host: string;
  readonly cookie: string;
  readonly referer: string;
  readonly userAgent: string;
}
const seen: Array<Seen> = [];
let server: ReturnType<typeof Bun.serve> | undefined;
/** Whether `/flip.mp4` has become a live stream. */
let flipped = false;

const TYPES: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m3u8: "application/vnd.apple.mpegurl",
  ts: "video/mp2t",
  vtt: "text/vtt",
};

/** Runs ffmpeg with `args`, failing the test when it fails. */
const ffmpeg = (...args: ReadonlyArray<string>) => {
  const run = Bun.spawnSync([FFMPEG ?? "ffmpeg", "-loglevel", "error", "-y", ...args]);
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed: ${run.stderr.toString()}`);
};

/** yt-dlp processes started under the test folder. */
const ytdlpProcesses = () =>
  // Linux only: macOS has no /proc, and the check is skipped there.
  (existsSync("/proc") ? readdirSync("/proc") : []).filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(root);
    } catch {
      return false;
    }
  });

beforeAll(() => {
  if (!REAL) return;
  mkdirSync(join(media, "hls"), { recursive: true });
  const clip = ["-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=25"];
  const tone = ["-f", "lavfi", "-i", "sine=duration=3"];
  ffmpeg(...clip, ...tone, "-c:v", "libx264", "-c:a", "aac", "-shortest", join(media, "clip.mp4"));
  ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=20:size=640x480:rate=25",
    "-f",
    "lavfi",
    "-i",
    "sine=duration=20",
    "-c:v",
    "libx264",
    "-b:v",
    "600k",
    "-c:a",
    "aac",
    "-shortest",
    join(media, "long.mp4"),
  );
  // HLS with video and sound apart, as streaming sites serve it.
  ffmpeg(
    ...clip,
    ...tone,
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    "-f",
    "hls",
    "-hls_time",
    "1",
    "-hls_playlist_type",
    "vod",
    "-master_pl_name",
    "master.m3u8",
    "-var_stream_map",
    "v:0,agroup:aud a:0,agroup:aud,default:yes",
    join(media, "hls", "stream_%v.m3u8"),
  );
  // And with both in one stream.
  const whole = ["-c:v", "libx264", "-g", "25", "-c:a", "aac", "-f", "hls", "-hls_time", "1"];
  ffmpeg(...clip, ...tone, ...whole, "-hls_playlist_type", "vod", join(media, "hls", "whole.m3u8"));
  // Pictures to disguise the pieces with, from very small to one that ffmpeg takes for the video.
  for (const [name, size] of [
    ["bmp", "1x1"],
    ["gif", "1x1"],
    ["png", "400x400"],
  ]) {
    const noise = `nullsrc=s=${size},geq=random(1)*255:128:128`;
    ffmpeg("-f", "lavfi", "-i", noise, "-frames:v", "1", join(media, `picture.${name}`));
  }
  writeFileSync(join(media, "picture.only"), readFileSync(join(media, "picture.png")));
  // The same streams with an English WebVTT track, as a site lists subtitles.
  writeFileSync(join(media, "hls", "en.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello\n");
  writeFileSync(
    join(media, "hls", "en.m3u8"),
    "#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:3,\nen.vtt\n#EXT-X-ENDLIST\n",
  );
  const master = readFileSync(join(media, "hls", "master.m3u8"), "utf8");
  writeFileSync(
    join(media, "hls", "subbed.m3u8"),
    master
      .replace(
        "#EXT-X-STREAM-INF:",
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="en.m3u8"\n#EXT-X-STREAM-INF:',
      )
      .replace(/(#EXT-X-STREAM-INF:[^\n]*)/, '$1,SUBTITLES="subs"'),
  );
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (incoming) => {
      const url = new URL(incoming.url);
      seen.push({
        path: url.pathname,
        host: incoming.headers.get("host") ?? "",
        cookie: incoming.headers.get("cookie") ?? "",
        referer: incoming.headers.get("referer") ?? "",
        userAgent: incoming.headers.get("user-agent") ?? "",
      });
      if (url.pathname === "/private.m3u8") {
        // A playlist whose segments are on a host the guard refuses.
        return new Response(
          `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://private.test:${server?.port}/hls/stream_00.ts\n#EXT-X-ENDLIST\n`,
          { headers: { "content-type": TYPES["m3u8"] ?? "" } },
        );
      }
      if (url.pathname === "/live.m3u8") {
        // No end to the playlist: a live stream.
        return new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\nhls/stream_00.ts\n",
          { headers: { "content-type": TYPES["m3u8"] ?? "" } },
        );
      }
      if (url.pathname === "/flip.mp4" && flipped) {
        // The same address, now a live stream.
        return new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\nhls/stream_00.ts\n",
          { headers: { "content-type": TYPES["m3u8"] ?? "" } },
        );
      }
      // A disguised stream whose site goes down once it has sent the pieces.
      if (url.pathname === "/disguised/down/master.m3u8" && flipped) {
        if (seen.some(({ path }) => path.startsWith("/disguised/down/") && path.endsWith(".ts"))) {
          return new Response("Down", { status: 503 });
        }
      }
      // The same streams with a picture in front of every piece: `/disguised/<picture>/<file>`.
      const [, kind, piece] = /^\/disguised\/(\w+)\/(.+\.ts)$/.exec(url.pathname) ?? [];
      if (kind !== undefined && piece !== undefined) {
        return new Response(
          Buffer.concat([
            readFileSync(join(media, `picture.${kind === "down" ? "bmp" : kind}`)),
            kind === "only" ? Buffer.alloc(0) : readFileSync(join(media, "hls", piece)),
          ]),
        );
      }
      if (url.pathname === "/login.mp4" && incoming.headers.get("cookie") !== "sid=letmein") {
        return new Response("Forbidden", { status: 403 });
      }
      const name =
        url.pathname === "/login.mp4"
          ? "/clip.mp4"
          : url.pathname === "/flip.mp4"
            ? "/long.mp4"
            : url.pathname.replace(/^\/disguised\/\w+\//, "/hls/");
      const file = Bun.file(join(media, name));
      const type = TYPES[name.split(".").pop() ?? ""] ?? "application/octet-stream";
      return file.size > 0
        ? new Response(file, { headers: { "content-type": type } })
        : new Response("Not found", { status: 404 });
    },
  });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  seen.length = 0;
  expect(ytdlpProcesses()).toEqual([]);
});

afterAll(async () => {
  await server?.stop(true);
  rmSync(root, { recursive: true, force: true });
});

/** What a test may replace, and what a second runtime of the same server shares with the first. */
interface Setup {
  readonly ffmpegPath?: string;
  readonly downloadDir?: string;
  readonly repository?: ReturnType<typeof memoryRepository>;
}

const setup = (
  speedLimit: number | null = null,
  ytdlpPath = YTDLP ?? "yt-dlp",
  shared: Setup = {},
) => {
  const downloadDir = shared.downloadDir ?? mkdtempSync(join(root, "downloads-"));
  const repository = shared.repository ?? memoryRepository();
  const settings = memorySettings({ downloadSpeedLimit: speedLimit, sortIntoFolders: false });
  const jobs = startJobs(
    jobsLayerWith(
      {
        downloadDir,
        secret: "test-secret-test-secret-test-secret",
        aria2cPath: findTool("aria2/aria2c", "aria2c") ?? "aria2c",
        ytdlp: {
          ytdlpPath,
          ffmpegPath: shared.ffmpegPath ?? FFMPEG ?? "ffmpeg",
          jsRuntime: QJS === null ? null : { engine: "quickjs", path: QJS },
          cacheDir: join(root, "cache"),
        },
        allowedHosts: ALLOWED,
      },
      { lookup, retryWaitSeconds: 0 },
    ).pipe(
      Layer.provide(repository.layer),
      Layer.provide(settings.layer),
      Layer.provide(memoryCategories().layer),
    ),
  );
  cleanups.push(jobs.dispose);
  const staging = (id: string) => join(downloadDir, ".hoard", "partial", id);
  return { downloadDir, jobs, staging, settings, repository };
};

const address = (path: string, host = "a.test") => `http://${host}:${server?.port}${path}`;

/** Adds a yt-dlp job and waits until it is finished, keeping every state it went through. */
const download = async (
  jobs: ReturnType<typeof setup>["jobs"],
  url: string,
  extra: Parameters<typeof request>[1] = {},
) => {
  const created = await jobs.run((service) =>
    service.create(request(url, { engine: "ytdlp", ...extra }), CREATOR),
  );
  const states: Array<JobState> = [];
  const job = await jobs.until(created.id, (next: Job) => {
    if (states.at(-1) !== next.state) states.push(next.state);
    return next.state === "done" || next.state === "failed";
  });
  return { job, states };
};

/** The streams in a file, by kind, as ffprobe reads them. */
const streamsOf = (path: string): ReadonlyArray<string> =>
  Bun.spawnSync([
    FFPROBE ?? "ffprobe",
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type",
    "-of",
    "csv=p=0",
    path,
  ])
    .stdout.toString()
    .trim()
    .split("\n");

/** The streams in a file as `kind:codec`, as ffprobe reads them. */
const codecsOf = (path: string): ReadonlyArray<string> =>
  Bun.spawnSync([
    FFPROBE ?? "ffprobe",
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,codec_name",
    "-of",
    "csv=p=0",
    path,
  ])
    .stdout.toString()
    .trim()
    .split("\n")
    .map((line) => line.split(",").reverse().join(":"));

/** A file's length in seconds, as ffprobe reads it. */
const durationOf = (path: string): number =>
  Number(
    Bun.spawnSync([
      FFPROBE ?? "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      path,
    ])
      .stdout.toString()
      .trim(),
  );

describe.skipIf(!REAL)("yt-dlp downloads", () => {
  test("a video file: looked up, downloaded, saved under its title, sent with referer and user agent", async () => {
    const { downloadDir, jobs, staging } = setup();
    const { job, states } = await download(jobs, address("/clip.mp4"), {
      referer: "http://a.test/watch?v=1",
      userAgent: "Mozilla/5.0 (test; rv:1)",
    });

    expect(job).toMatchObject({
      state: "done",
      fileName: "clip.mp4",
      engine: "ytdlp",
      error: null,
    });
    expect(states[0]).toBe("queued");
    expect(states).toContain("resolving");
    expect(states).toContain("downloading");
    expect(states.at(-1)).toBe("done");
    // The tags written into it change its size a little; the size is the saved file's.
    expect(job.sizeBytes).toBe(Bun.file(join(downloadDir, "clip.mp4")).size);
    expect(readdirSync(downloadDir).filter((name) => name !== ".hoard")).toEqual(["clip.mp4"]);
    expect(existsSync(staging(job.id))).toBe(false);
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect(request).toMatchObject({
        referer: "http://a.test/",
        userAgent: "Mozilla/5.0 (test; rv:1)",
      });
    }
  });

  test("a name that looks like one of yt-dlp's own prefixes is kept as it is", async () => {
    const { jobs } = setup();
    const { job } = await download(jobs, address("/clip.mp4"), { fileName: "thumbnail: cut.mp4" });
    expect(job).toMatchObject({ state: "done", fileName: "thumbnail： cut.mp4" });
  });

  test("audio only: the sound alone, as M4A, under the user's name", async () => {
    const { downloadDir, jobs } = setup();
    const { job } = await download(jobs, address("/clip.mp4"), {
      media: { kind: "audio", maxHeight: null },
      fileName: "My song.mp3",
    });
    expect(job).toMatchObject({ state: "done", fileName: "My song.m4a" });
    expect(streamsOf(join(downloadDir, "My song.m4a"))).toEqual(["audio"]);
  });

  test("HLS with video and sound apart is merged into one file", async () => {
    const { downloadDir, jobs } = setup();
    const { job, states } = await download(jobs, address("/hls/master.m3u8"));
    expect(job.state).toBe("done");
    expect(job.fileName).toMatch(/^master\.(mp4|mkv)$/);
    expect(states).toContain("post-processing");
    expect([...streamsOf(join(downloadDir, job.fileName ?? ""))].sort()).toEqual([
      "audio",
      "video",
    ]);
  });

  test("subtitles up to 1080p: one MP4, the subtitles in it as mov_text", async () => {
    const { downloadDir, jobs } = setup();
    const { job } = await download(jobs, address("/hls/subbed.m3u8"), {
      media: { kind: "video", maxHeight: 720, subtitles: [{ lang: "en", auto: false }] },
    });
    expect(job).toMatchObject({ state: "done", fileName: "subbed.mp4" });
    expect(readdirSync(downloadDir).filter((name) => name !== ".hoard")).toEqual(["subbed.mp4"]);
    expect(codecsOf(join(downloadDir, "subbed.mp4"))).toContain("subtitle:mov_text");
  });

  test("subtitles at the best quality: one MKV, the subtitles in it as served", async () => {
    const { downloadDir, jobs } = setup();
    const { job } = await download(jobs, address("/hls/subbed.m3u8"), {
      media: { kind: "video", maxHeight: null, subtitles: [{ lang: "en", auto: false }] },
    });
    expect(job).toMatchObject({ state: "done", fileName: "subbed.mkv" });
    expect(readdirSync(downloadDir).filter((name) => name !== ".hoard")).toEqual(["subbed.mkv"]);
    expect(codecsOf(join(downloadDir, "subbed.mkv"))).toContain("subtitle:webvtt");
  });

  test("cookies reach the site only through the cookie file, and only the site", async () => {
    const { jobs } = setup();
    const { job } = await download(jobs, address("/login.mp4"), {
      cookies: [cookie("a.test", "sid", "letmein"), cookie("b.test", "other", "no")],
    });
    expect(job.state).toBe("done");
    expect(seen.every((request) => request.cookie === "sid=letmein")).toBe(true);
    expect(readdirSync(tmpdir()).filter((name) => /^hoard-[0-9a-f-]{36}$/.test(name))).toEqual([]);
  });

  test("a segment on a refused host fails the job with the guard's reason", async () => {
    const { jobs } = setup();
    const { job } = await download(jobs, address("/private.m3u8"));
    expect(job.state).toBe("failed");
    expect(job.error).toContain("private");
    expect(seen.some((request) => request.host.startsWith("private.test"))).toBe(false);
  });

  test("a live stream is refused before anything is fetched", async () => {
    const { jobs } = setup();
    const { job } = await download(jobs, address("/live.m3u8"));
    expect(job).toMatchObject({
      state: "failed",
      error: "Live streams and clips can't be downloaded yet",
    });
    expect(seen.some((request) => request.path.endsWith(".ts"))).toBe(false);
  });

  test("processing that fails after the media arrived keeps it, and a resume only processes", async () => {
    // An ffmpeg that tells its version, as yt-dlp asks it, and fails on any file.
    const broken = mkdtempSync(join(root, "broken-ffmpeg-"));
    const realFolder = dirname(FFMPEG ?? "ffmpeg");
    writeFileSync(
      join(broken, "ffmpeg"),
      `#!/bin/sh\ncase "$*" in *file:*) echo "broken on purpose" >&2; exit 1;; esac\nexec "${FFMPEG}" "$@"\n`,
    );
    writeFileSync(
      join(broken, "ffprobe"),
      `#!/bin/sh\nexec "${join(realFolder, "ffprobe")}" "$@"\n`,
    );
    chmodSync(join(broken, "ffmpeg"), 0o755);
    chmodSync(join(broken, "ffprobe"), 0o755);

    const first = setup(null, undefined, { ffmpegPath: join(broken, "ffmpeg") });
    const created = await first.jobs.run((service) =>
      service.create(
        request(address("/hls/master.m3u8"), {
          engine: "ytdlp",
          cookies: [cookie("a.test", "sid", "kept")],
        }),
        CREATOR,
      ),
    );
    const paused = await first.jobs.until(
      created.id,
      (next) => next.state === "paused" || next.state === "failed" || next.state === "done",
    );
    expect(paused.state).toBe("paused");
    expect(paused.error).toContain("Postprocessing");
    expect(readdirSync(join(first.staging(created.id), "parts")).length).toBeGreaterThan(0);
    expect(first.repository.records.get(created.id)?.cookies).not.toBeNull();
    await first.jobs.dispose();

    // The same server with a working ffmpeg: the resume fetches no media again.
    seen.length = 0;
    const second = setup(null, undefined, {
      downloadDir: first.downloadDir,
      repository: first.repository,
    });
    await second.jobs.run((service) => service.resume(created.id));
    const done = await second.jobs.until(
      created.id,
      (next) => next.state === "done" || next.state === "failed",
    );
    expect(done).toMatchObject({ state: "done", error: null });
    expect([...streamsOf(join(first.downloadDir, done.fileName ?? ""))].sort()).toEqual([
      "audio",
      "video",
    ]);
    expect(seen.some((request) => request.path.endsWith(".ts"))).toBe(false);
  });

  // Without the refusal of pictures, `whole` as PNG would be "done" as a video of the pictures.
  for (const [kind, list] of [
    ["bmp", "master"],
    ["bmp", "whole"],
    ["gif", "whole"],
    ["png", "master"],
    ["png", "whole"],
  ]) {
    test(`a stream (${list}) disguised as ${kind} pictures becomes the video behind them`, async () => {
      const { downloadDir, jobs } = setup();
      const { job, states } = await download(jobs, address(`/disguised/${kind}/${list}.m3u8`));
      expect(job).toMatchObject({ state: "done", error: null });
      // The pieces came once: the disguise is taken off what was downloaded.
      const pieces = seen.filter(({ path }) => path.endsWith(".ts")).map(({ path }) => path);
      expect(pieces.length).toBe(new Set(pieces).size);
      expect(states).toEqual([...new Set(states)]);
      const file = join(downloadDir, job.fileName ?? "");
      expect([...codecsOf(file)].sort()).toEqual(["audio:aac", "video:h264"]);
      expect(durationOf(file)).toBeCloseTo(3, 0);
      const log = await jobs.run((service) => service.log(job.id));
      expect(log.map(({ text }) => text)).toContain(
        "The site disguised the video as pictures; that is taken off",
      );
    });
  }

  test("the sound alone of a disguised stream", async () => {
    const { downloadDir, jobs } = setup();
    const { job } = await download(jobs, address("/disguised/png/master.m3u8"), {
      media: { kind: "audio", maxHeight: null },
    });
    expect(job).toMatchObject({ state: "done", error: null });
    expect(codecsOf(join(downloadDir, job.fileName ?? ""))).toEqual(["audio:aac"]);
  });

  test("a disguised download that an older Hoard gave up on is finished by a resume", async () => {
    const older = setup();
    const created = await older.jobs.run((service) =>
      service.create(request(address("/disguised/only/master.m3u8"), { engine: "ytdlp" }), CREATOR),
    );
    const paused = await older.jobs.until(
      created.id,
      ({ state }) => state === "paused" || state === "failed" || state === "done",
    );
    expect(paused).toMatchObject({
      state: "paused",
      error: "The site sent pictures instead of a video",
    });
    // What such a job has on disk: whole files, still disguised.
    const parts = join(older.staging(created.id), "parts");
    const files = readdirSync(parts).filter((name) => !name.includes(".temp."));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const stream = /audio|aud/i.test(name) ? "stream_1" : "stream_0";
      const pieces = readdirSync(join(media, "hls")).filter(
        (piece) => piece.startsWith(stream) && piece.endsWith(".ts"),
      );
      const picture = readFileSync(join(media, "picture.bmp"));
      writeFileSync(
        join(parts, name),
        Buffer.concat(
          pieces.sort().flatMap((piece) => [picture, readFileSync(join(media, "hls", piece))]),
        ),
      );
    }
    seen.length = 0;
    await older.jobs.run((service) => service.resume(created.id));
    const done = await older.jobs.until(
      created.id,
      ({ state, error }) =>
        state === "done" || state === "failed" || (state === "paused" && error !== paused.error),
    );
    expect(done).toMatchObject({ state: "done", error: null });
    expect(seen.some(({ path }) => path.endsWith(".ts"))).toBe(false);
    expect([...codecsOf(join(older.downloadDir, done.fileName ?? ""))].sort()).toEqual([
      "audio:aac",
      "video:h264",
    ]);
  });

  test("a site that is down when the disguise is off keeps the download, and a resume finishes it", async () => {
    const { downloadDir, jobs, staging } = setup();
    flipped = true;
    try {
      const created = await jobs.run((service) =>
        service.create(
          request(address("/disguised/down/master.m3u8"), { engine: "ytdlp" }),
          CREATOR,
        ),
      );
      const over = ({ state }: Job) => state === "paused" || state === "failed" || state === "done";
      const paused = await jobs.until(created.id, over);
      expect(paused.state).toBe("paused");
      expect(paused.error).toContain("503");
      const parts = readdirSync(join(staging(created.id), "parts"));
      expect(parts.length).toBeGreaterThan(0);

      // Still down: a resume is no reason to delete them either.
      await jobs.run((service) => service.resume(created.id));
      await jobs.until(created.id, ({ state }) => state === "resolving");
      const again = await jobs.until(created.id, over);
      expect(again).toMatchObject({ state: "paused", error: paused.error });
      expect(readdirSync(join(staging(created.id), "parts"))).toEqual(parts);

      flipped = false;
      seen.length = 0;
      await jobs.run((service) => service.resume(created.id));
      const done = await jobs.until(created.id, (job) => over(job) && job.state !== "paused");
      expect(done).toMatchObject({ state: "done", error: null });
      expect(seen.some(({ path }) => path.endsWith(".ts"))).toBe(false);
      expect(durationOf(join(downloadDir, done.fileName ?? ""))).toBeCloseTo(3, 0);
    } finally {
      flipped = false;
    }
  });

  test("a page refused on a resume keeps the earlier attempt's files and cookies", async () => {
    flipped = false;
    const { jobs, staging, repository } = setup(100_000);
    const created = await jobs.run((service) =>
      service.create(
        request(address("/flip.mp4"), {
          engine: "ytdlp",
          cookies: [cookie("a.test", "sid", "kept")],
        }),
        CREATOR,
      ),
    );
    await jobs.until(created.id, (next) => next.doneBytes > 100_000);
    await jobs.run((service) => service.pause(created.id));
    const parts = readdirSync(join(staging(created.id), "parts"));
    expect(parts.length).toBeGreaterThan(0);

    flipped = true;
    try {
      await jobs.run((service) => service.resume(created.id));
      await jobs.until(created.id, (next) => next.state === "resolving");
      const refused = await jobs.until(
        created.id,
        (next) => next.state === "paused" || next.state === "failed",
      );
      expect(refused).toMatchObject({
        state: "paused",
        error: "Live streams and clips can't be downloaded yet",
      });
      expect(readdirSync(join(staging(created.id), "parts"))).toEqual(parts);
      expect(repository.records.get(created.id)?.cookies).not.toBeNull();
    } finally {
      flipped = false;
    }
  });

  test("a page that is not there fails with yt-dlp's reason", async () => {
    const { jobs } = setup();
    const { job } = await download(jobs, address("/missing.mp4"));
    expect(job.state).toBe("failed");
    expect(job.error).toContain("404");
  });

  // Reads other processes' command lines from /proc, which macOS does not have.
  test.skipIf(!existsSync("/proc"))(
    "no cookie, referer or user agent is on any command line while it downloads",
    async () => {
      const { jobs } = setup(50_000);
      const secrets = [
        "sid-value-on-no-command-line",
        "http://b.test/",
        "Agent-On-No-Command-Line",
      ];
      const created = await jobs.run((service) =>
        service.create(
          request(address("/long.mp4"), {
            engine: "ytdlp",
            cookies: [cookie("a.test", "sid", secrets[0] ?? "")],
            referer: "http://b.test/page",
            userAgent: secrets[2],
          }),
          CREATOR,
        ),
      );
      await jobs.until(created.id, (next) => next.doneBytes > 0);
      const commandLines = readdirSync("/proc")
        .filter((pid) => /^\d+$/.test(pid))
        .flatMap((pid) => {
          try {
            return [readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ")];
          } catch {
            return [];
          }
        });
      // yt-dlp and what it starts name the test's folder; other processes are not this test's.
      const ours = commandLines.filter((line) => line.includes(root));
      expect(ours.some((line) => line.includes("yt-dlp"))).toBe(true);
      for (const secret of secrets) {
        expect([secret, ours.some((line) => line.includes(secret))]).toEqual([secret, false]);
      }
      await jobs.run((service) => service.remove(created.id, { deleteFile: false }));
    },
  );

  test("a pause keeps the partial download and a resume continues it", async () => {
    const { downloadDir, jobs, staging } = setup(100_000);
    const created = await jobs.run((service) =>
      service.create(request(address("/long.mp4"), { engine: "ytdlp" }), CREATOR),
    );
    const partway = await jobs.until(created.id, (next) => next.doneBytes > 150_000);
    await jobs.run((service) => service.pause(created.id));
    await jobs.until(created.id, (next) => next.state === "paused");
    expect(readdirSync(join(staging(created.id), "parts"))).toEqual(["long.mp4.part"]);

    await jobs.run((service) => service.resume(created.id));
    const resumed = await jobs.until(created.id, (next) => next.state === "downloading");
    expect(resumed.doneBytes).toBeGreaterThanOrEqual(partway.doneBytes);
    const done = await jobs.until(
      created.id,
      (next) => next.state === "done" || next.state === "failed",
    );
    expect(done.state).toBe("done");
    // Whole after the resume: both streams, all 20 seconds (its tags change its size a little).
    const saved = join(downloadDir, "long.mp4");
    expect([...streamsOf(saved)].sort()).toEqual(["audio", "video"]);
    expect(durationOf(saved)).toBeCloseTo(20, 0);
  });

  test("removing a running job stops yt-dlp and deletes its partial files", async () => {
    const { jobs, staging } = setup(50_000);
    const created = await jobs.run((service) =>
      service.create(request(address("/long.mp4"), { engine: "ytdlp" }), CREATOR),
    );
    await jobs.until(created.id, (next) => next.doneBytes > 0);
    await jobs.run((service) => service.remove(created.id, { deleteFile: false }));
    expect(existsSync(staging(created.id))).toBe(false);
  });
});

test("a job with choices must be a yt-dlp job", async () => {
  const { jobs } = setup();
  const refused = await jobs.run((service) =>
    service
      .create(request(address("/clip.mp4"), { media: { kind: "audio", maxHeight: null } }), CREATOR)
      .pipe(Effect.flip),
  );
  expect(refused).toMatchObject({
    _tag: "UrlRefused",
    reason: "Video and sound choices are only for streaming sites",
  });
});

test("what yt-dlp started does not outlive it, nor hold its job open", async () => {
  // A yt-dlp that leaves a helper behind, holding its output, and fails.
  const fake = join(root, "leaves-a-helper");
  // Its own length, so another run of the tests is not taken for it.
  const helper = `sleep 301.${process.pid}`;
  writeFileSync(fake, `#!/bin/sh\n${helper} &\necho "ERROR: broke" >&2\nexit 1\n`);
  chmodSync(fake, 0o755);
  const { jobs } = setup(null, fake);
  // Never fetched: the stand-in fails at once, with or without the media server.
  const { job } = await download(jobs, "http://a.test/clip.mp4");
  expect(job).toMatchObject({ state: "failed", error: "broke" });
  await Bun.sleep(100);
  expect(Bun.spawnSync(["pgrep", "-f", helper]).exitCode).toBe(1);
});
