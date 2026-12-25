import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { SUBTITLE_LANG } from "../../domain/Job.ts";
import { LookupFailed, type ResolveRequest } from "../../domain/Resolve.ts";
import { HostGuard, hostGuardLayer, type Lookup } from "../jobs/hostGuard.ts";
import { cookie } from "../jobs/testKit.testing.ts";
import { MEDIA_TOOLS } from "./fixture.testing.ts";
import { startGuardProxy } from "./guardProxy.ts";
import { fileAnswer, lookupArguments, makePageLookup, summarize } from "./lookup.ts";
import { cookieHeader, dispositionName, probeFile } from "./probe.ts";
import type { YtdlpOptions } from "./ytdlp.ts";

setDefaultTimeout(60_000);

const { YTDLP, FFMPEG, QJS, REAL } = MEDIA_TOOLS;

const OPTIONS: YtdlpOptions = {
  ytdlpPath: "/opt/hoard/tools/yt-dlp/yt-dlp",
  ffmpegPath: "/opt/hoard/tools/ffmpeg/bin/ffmpeg",
  jsRuntime: { engine: "quickjs", path: "/opt/hoard/tools/quickjs/qjs" },
  cacheDir: "/data/cache/yt-dlp",
};

describe("the lookup's options", () => {
  test("one JSON answer, no playlist entries, and the same safety options as a download", () => {
    const args = lookupArguments(OPTIONS, true);
    for (const option of [
      "-J",
      "--flat-playlist",
      "--no-playlist",
      "--ignore-config",
      "--no-plugin-dirs",
      "--no-update",
    ]) {
      expect(args).toContain(option);
    }
    expect(args.slice(args.indexOf("--cookies"), args.indexOf("--cookies") + 2)).toEqual([
      "--cookies",
      "/dev/fd/3",
    ]);
    expect(args).toContain("/dev/fd/4");
    expect(args).toContain("quickjs:/opt/hoard/tools/quickjs/qjs");
    // Live streams and clips are refused as a download refuses them.
    const filters = args.indexOf("--break-match-filters");
    expect(args.slice(filters, filters + 2)).toEqual([
      "--break-match-filters",
      "!is_live & !section_start & !section_end",
    ]);
    expect(args.slice(-2)).toEqual(["--batch-file", "-"]);
    expect(lookupArguments(OPTIONS, false)).not.toContain("--cookies");
  });
});

describe("what a lookup answers", () => {
  const page = {
    _type: "video",
    extractor_key: "Youtube",
    title: "A song\u0000 (live)",
    duration: 245.4,
    thumbnail: "https://i.ytimg.com/vi/x/maxresdefault.webp",
    ext: "webm",
    formats: [
      { format_id: "140", vcodec: "none", acodec: "mp4a.40.2", url: "https://r.example/140" },
      { format_id: "137", vcodec: "avc1", acodec: "none", width: 1920, height: 1080 },
      { format_id: "136", vcodec: "avc1", acodec: "none", width: 1280, height: 720 },
      { format_id: "299", vcodec: "avc1", acodec: "none", width: 1920, height: 1080 },
      // A portrait video's 1080p is 1080 wide.
      { format_id: "s", vcodec: "vp9", acodec: "none", width: 1080, height: 1920 },
      { format_id: "x", vcodec: "vp9", acodec: "none", height: 99_999 },
    ],
    subtitles: {
      en: [{ ext: "vtt", url: "https://s.example/en", name: "English (United States)" }],
      live_chat: [{ ext: "json", url: "https://s.example/chat" }],
      "pt-BR": [{ ext: "vtt", url: "https://s.example/pt" }],
      "en; rm": [{ ext: "vtt", url: "https://s.example/x" }],
      fr: [],
    },
    automatic_captions: {
      de: [{ ext: "vtt", url: "https://s.example/de" }],
      // yt-dlp takes the site's own English track instead, so this is not offered.
      en: [{ ext: "vtt", url: "https://s.example/en-auto" }],
      all: [{ ext: "vtt", url: "https://s.example/all" }],
    },
  };

  test("a page: its title, length, picture, heights, sound and subtitles, bounded", () => {
    expect(summarize(page, "https://www.youtube.com/watch?v=x")).toEqual({
      engine: "ytdlp",
      title: "A song  (live)",
      uploader: null,
      durationSeconds: 245,
      thumbnail: "https://i.ytimg.com/vi/x/maxresdefault.webp",
      heights: [1080, 720],
      // No sizes in this answer: unknown, never guessed.
      qualities: [
        { height: 1080, bytes: null, container: "mp4" },
        { height: 720, bytes: null, container: "mp4" },
      ],
      hasAudio: true,
      audio: { bytes: null, ext: "m4a" },
      subtitles: [
        { lang: "en", name: "English (United States)", auto: false },
        { lang: "pt-BR", name: "Brazilian Portuguese", auto: false },
        { lang: "de", name: "German", auto: true },
      ],
      suggestedName: "A song  (live).webm",
      suggestedTags: [],
      file: null,
    });
  });

  test("a container is what yt-dlp would save: by codec, or a lone format's own", () => {
    const aac = { vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", filesize: 1 };
    const container = (...formats: ReadonlyArray<Record<string, unknown>>) => {
      const answer = summarize(
        { _type: "video", extractor_key: "X", title: "T", categories: ["Music"], formats },
        "https://x.example/v",
      );
      return "qualities" in answer ? answer.qualities[0]?.container : undefined;
    };
    const video = (vcodec: string, ext: string, acodec: string | null = "none") => ({
      vcodec,
      acodec,
      ext,
      height: 720,
    });
    expect(container(video("avc1.64", "mp4"), aac)).toBe("mp4");
    expect(container(video("vp9", "webm"), aac)).toBe("mkv");
    expect(container(video("av01.0.05M.08", "webm"), aac)).toBe("mp4");
    // The codec decides, not the parts' extensions.
    expect(container(video("vp09.00.31.08", "mp4"), aac)).toBe("mkv");
    expect(container(video("hvc1.1.6", "mp4"), aac)).toBe("mkv");
    expect(container(video("hevc", "mp4"), aac)).toBe("mp4");
    // Nothing to merge: the file as the site has it.
    expect(container(video("vp9", "webm", "opus"))).toBeNull();
    expect(container(video("avc1", "mp4", "mp4a.40.2"))).toBe("mp4");
    // Silent for sure is MP4; a sound yt-dlp cannot name is unknown.
    expect(container({ vcodec: "avc1", acodec: "none", height: 720 })).toBe("mp4");
    expect(container({ vcodec: "avc1", height: 720 })).toBeNull();
    // With no H.264, VP9 is taken before AV1, however large.
    expect(
      container(
        { ...video("av01", "webm"), filesize: 9 },
        { ...video("vp9", "webm"), filesize: 1 },
        aac,
      ),
    ).toBe("mkv");
  });

  test("sound that only comes inside a video has no size of its own; a category is a tag", () => {
    expect(
      summarize(
        {
          _type: "video",
          extractor_key: "X",
          title: "T",
          categories: ["Music"],
          formats: [
            { vcodec: "avc1", acodec: "mp4a.40.2", ext: "mp4", height: 360, filesize: 9000 },
          ],
        },
        "https://x.example/v",
      ),
    ).toMatchObject({ audio: { bytes: null, ext: "m4a" }, suggestedTags: ["music"] });
  });

  test("each height's size is what the download would pick: H.264 first, with the best AAC", () => {
    const answer = summarize(
      {
        _type: "video",
        extractor_key: "Youtube",
        title: "Sizes",
        channel: "A channel\u0007",
        uploader: "someone else",
        formats: [
          { vcodec: "none", acodec: "opus", ext: "webm", abr: 160, filesize: 3_000 },
          { vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", abr: 129, filesize: 2_000 },
          { vcodec: "none", acodec: "mp4a.40.5", ext: "m4a", abr: 48, filesize: 900 },
          // At 1080 the H.264 one wins over a VP9 one with more bits.
          { vcodec: "vp9", acodec: "none", height: 1080, tbr: 4000, filesize: 90_000 },
          { vcodec: "avc1.640028", acodec: "none", height: 1080, tbr: 3000, filesize: 50_000 },
          // At 2160 there is only VP9: MKV.
          { vcodec: "vp9", acodec: "none", height: 2160, tbr: 12_000, filesize_approx: 400_000 },
          // At 360 a combined format with its own sound, and no size.
          { vcodec: "avc1", acodec: "mp4a.40.2", height: 360, tbr: 600 },
        ],
      },
      "https://www.youtube.com/watch?v=y",
    );
    expect(answer).toMatchObject({
      uploader: "A channel",
      heights: [2160, 1080, 360],
      qualities: [
        { height: 2160, bytes: 402_000, container: "mkv" },
        { height: 1080, bytes: 52_000, container: "mp4" },
        { height: 360, bytes: null, container: "mp4" },
      ],
      audio: { bytes: 2_000, ext: "m4a" },
    });
  });

  test("long fields are cut and odd ones dropped", () => {
    const answer = summarize(
      {
        ...page,
        title: "t".repeat(1000),
        thumbnail: "javascript:alert(1)",
        duration: "long",
        subtitles: Object.fromEntries(
          Array.from({ length: 150 }, (_, n) => [
            `x${String.fromCharCode(97 + (n % 26))}-${n}`,
            [{}],
          ]),
        ),
      },
      "https://a.example/v",
    );
    expect(answer).not.toBeInstanceOf(LookupFailed);
    if (answer instanceof LookupFailed) return;
    expect(answer.title).toHaveLength(300);
    expect(answer.thumbnail).toBeNull();
    // Short as given, but too long once escaped as it would be sent.
    const escaped = summarize(
      { ...page, thumbnail: `https://i.example/${"é".repeat(2000)}` },
      "https://a.example/v",
    );
    expect(escaped).toMatchObject({ thumbnail: null });
    expect(answer.durationSeconds).toBeNull();
    expect(answer.subtitles).toHaveLength(100);
  });

  test("a file itself, as yt-dlp's generic extractor finds it, is aria2's", () => {
    expect(
      summarize(
        {
          _type: "video",
          extractor_key: "Generic",
          direct: true,
          title: "file",
          ext: "unknown_video",
          url: "https://files.example/get/file.zip",
        },
        "https://files.example/get/file.zip",
      ),
    ).toMatchObject({
      engine: "aria2",
      suggestedName: "file.zip",
      heights: [],
      qualities: [],
      audio: null,
      uploader: null,
      hasAudio: true,
    });
  });

  test("never offers `all`, which yt-dlp reads as every track", () => {
    for (const lang of ["all", "ALL", "All"]) expect(SUBTITLE_LANG.test(lang)).toBe(false);
    expect(SUBTITLE_LANG.test("ale")).toBe(true);
  });

  test("a playlist is refused with a reason", () => {
    expect(summarize({ _type: "playlist", entries: [] }, "https://a.example/list")).toEqual(
      new LookupFailed({
        kind: "playlist",
        reason: "This address is a playlist. Send the page of one of its videos instead.",
      }),
    );
  });

  test("sound only when no format lacks it", () => {
    const silent = summarize(
      { ...page, formats: [{ vcodec: "avc1", acodec: "none", height: 720 }] },
      "https://a.example/v",
    );
    expect(silent).toMatchObject({ hasAudio: false, heights: [720] });
  });
});

/** Fake names, so that hosts differ although all of them are this machine. */
const fakeDns: Lookup = async (host) => {
  if (["a.test", "private.test"].includes(host)) return ["127.0.0.1"];
  throw new Error("ENOTFOUND");
};

const root = mkdtempSync(join(tmpdir(), "hoard-lookup-test-"));
const media = join(root, "media");
let server: ReturnType<typeof Bun.serve> | undefined;
/** Requests the site saw: path and cookie. */
const seen: Array<{ readonly path: string; readonly cookie: string }> = [];

const TYPES: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m3u8: "application/vnd.apple.mpegurl",
  ts: "video/mp2t",
  vtt: "text/vtt",
  html: "text/html",
  zip: "application/zip",
};

const ffmpeg = (...args: ReadonlyArray<string>) => {
  const run = Bun.spawnSync([FFMPEG ?? "ffmpeg", "-loglevel", "error", "-y", ...args]);
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed: ${run.stderr.toString()}`);
};

beforeAll(() => {
  if (!REAL) return;
  mkdirSync(join(media, "hls"), { recursive: true });
  const clip = ["-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=25"];
  const tone = ["-f", "lavfi", "-i", "sine=duration=2"];
  ffmpeg(...clip, ...tone, "-c:v", "libx264", "-c:a", "aac", "-shortest", join(media, "clip.mp4"));
  ffmpeg(
    ...clip,
    "-c:v",
    "libx264",
    "-f",
    "hls",
    "-hls_time",
    "1",
    "-hls_playlist_type",
    "vod",
    join(media, "hls", "video.m3u8"),
  );
  writeFileSync(join(media, "hls", "en.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n");
  writeFileSync(
    join(media, "hls", "en.m3u8"),
    "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:2,\nen.vtt\n#EXT-X-ENDLIST\n",
  );
  writeFileSync(
    join(media, "hls", "master.m3u8"),
    [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="en.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=320x240,CODECS="avc1.64000d",SUBTITLES="subs"',
      "video.m3u8",
      "",
    ].join("\n"),
  );
  writeFileSync(join(media, "file.zip"), new Uint8Array(4096).fill(7));
  writeFileSync(
    join(media, "concert.html"),
    `<html><head><title>T</title><meta property="og:title" content="My concert">
<meta property="og:image" content="https://img.example/concert.jpg">
<meta property="og:video" content="/hls/master.m3u8"></head><body></body></html>`,
  );
  writeFileSync(
    join(media, "list.html"),
    '<html><head><title>Two</title></head><body><video src="/clip.mp4"></video><video src="/hls/video.m3u8"></video></body></html>',
  );
  writeFileSync(
    join(media, "plain.html"),
    "<html><head><title>Words</title></head><body>Hi</body></html>",
  );
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (incoming) => {
      const url = new URL(incoming.url);
      seen.push({ path: url.pathname, cookie: incoming.headers.get("cookie") ?? "" });
      if (url.pathname === "/live.m3u8") {
        // No end to the playlist: a live stream.
        return new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\nhls/video0.ts\n",
          { headers: { "content-type": TYPES["m3u8"] ?? "" } },
        );
      }
      // A file yt-dlp's own request never gets an answer about; a ranged one does.
      if (url.pathname === "/slow.bin") {
        return incoming.headers.get("range") === "bytes=0-0"
          ? new Response("x", {
              status: 206,
              headers: {
                "content-range": "bytes 0-0/123456",
                "content-type": "application/x-thing",
              },
            })
          : new Promise<Response>(() => {});
      }
      // A file whose first byte takes a while, for the probe.
      if (url.pathname === "/lazy.bin") {
        const answer = () => new Response("x".repeat(100));
        return incoming.headers.get("range") === "bytes=0-0"
          ? Bun.sleep(1500).then(answer)
          : answer();
      }
      // Never answers, so the lookup's time runs out.
      if (url.pathname === "/stall.html") return new Promise<Response>(() => {});
      // Files for the probe: one that honours a range, one that does not, a named one, redirects.
      if (url.pathname === "/ranged.bin") {
        return incoming.headers.get("range") === "bytes=0-0"
          ? new Response("x", {
              status: 206,
              headers: {
                "content-range": "bytes 0-0/123456",
                "content-type": "application/x-thing",
              },
            })
          : new Response("x".repeat(123_456));
      }
      if (url.pathname === "/whole.bin") {
        return new Response("y".repeat(2048), { headers: { "content-type": "image/png; q=1" } });
      }
      if (url.pathname === "/named") {
        return new Response("z", {
          status: 206,
          headers: {
            "content-range": "bytes 0-0/10",
            "content-disposition": "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
          },
        });
      }
      if (url.pathname === "/hop") {
        return new Response(null, { status: 302, headers: { location: "/ranged.bin" } });
      }
      if (url.pathname === "/away") {
        return new Response(null, {
          status: 302,
          headers: { location: `http://private.test:${url.port}/ranged.bin` },
        });
      }
      if (url.pathname === "/login.html" && incoming.headers.get("cookie") !== "sid=letmein") {
        return new Response("Forbidden", { status: 403 });
      }
      const name = url.pathname === "/login.html" ? "/concert.html" : url.pathname;
      const file = Bun.file(join(media, name));
      const type = TYPES[name.split(".").pop() ?? ""] ?? "application/octet-stream";
      return file.size > 0
        ? new Response(file, { headers: { "content-type": type } })
        : new Response("Not found", { status: 404 });
    },
  });
});

afterAll(async () => {
  await server?.stop(true);
  rmSync(root, { recursive: true, force: true });
});

/** A probe that learned nothing. */
const unknownProbe = {
  file: { host: "dl.example", sizeBytes: null, contentType: null, resumable: null },
  fileName: null,
};

/** The SSRF rule over the fake names, `a.test` allowed although it is this machine. */
const guardFor = () =>
  Effect.runPromise(
    Effect.service(HostGuard).pipe(Effect.provide(hostGuardLayer(["a.test"], fakeDns))),
  );

/** A lookup over the real yt-dlp, behind a real guard proxy. */
const lookupWith = async (
  bounds = { timeoutSeconds: 45, concurrent: 2, outputBytes: 16 << 20 },
) => {
  const guard = await guardFor();
  const proxy = await startGuardProxy(guard);
  const lookup = makePageLookup(
    {
      ytdlpPath: YTDLP ?? "yt-dlp",
      ffmpegPath: FFMPEG ?? "ffmpeg",
      jsRuntime: QJS === null ? null : { engine: "quickjs", path: QJS },
      cacheDir: join(root, "cache"),
    },
    proxy,
    guard,
    bounds,
  );
  const resolve = (url: string, extra: Partial<ResolveRequest> = {}) =>
    Effect.runPromise(lookup.resolve({ url, cookies: [], ...extra }).pipe(Effect.result));
  const inspect = (url: string, extra: Partial<ResolveRequest> = {}) =>
    Effect.runPromise(lookup.inspect({ url, cookies: [], ...extra }).pipe(Effect.result));
  return { resolve, inspect, close: () => proxy.close() };
};

const address = (path: string, host = "a.test") => `http://${host}:${server?.port}${path}`;

/**
 * This run's lookup processes, which must all be gone after each one: their
 * command line names the run's cache. Linux only: macOS has no /proc, and the
 * check is skipped there.
 */
const lookupProcesses = () =>
  (existsSync("/proc") ? readdirSync("/proc") : []).filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      const line = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return line.includes("--flat-playlist") && line.includes(root);
    } catch {
      return false;
    }
  });

/** The folders this run's lookups kept, which must all be gone after each one. */
const lookupFolders = () => {
  try {
    return readdirSync(join(root, "cache", "hoard-lookups"));
  } catch {
    return [];
  }
};

describe.skipIf(!REAL)("lookups with the real yt-dlp", () => {
  test("a page with a video: yt-dlp's, with its title, picture and subtitles", async () => {
    const { resolve, close } = await lookupWith();
    const found = await resolve(address("/concert.html"));
    await close();
    expect(found._tag).toBe("Success");
    if (found._tag !== "Success") return;
    expect(found.success).toMatchObject({
      engine: "ytdlp",
      title: "My concert",
      thumbnail: "https://img.example/concert.jpg",
      heights: [240],
      subtitles: [{ lang: "en", name: "English", auto: false }],
      suggestedName: "My concert.mp4",
    });
  });

  test("a video file and any other file are aria2's", async () => {
    const { resolve, close } = await lookupWith();
    const clip = await resolve(address("/clip.mp4"));
    const zip = await resolve(address("/file.zip"));
    await close();
    expect(clip).toMatchObject({ success: { engine: "aria2", suggestedName: "clip.mp4" } });
    expect(zip).toMatchObject({ success: { engine: "aria2", suggestedName: "file.zip" } });
  });

  test("cookies reach the site, so a page behind a login is looked up", async () => {
    const { resolve, close } = await lookupWith();
    seen.length = 0;
    const found = await resolve(address("/login.html"), {
      cookies: [cookie("a.test", "sid", "letmein")],
    });
    await close();
    expect(found).toMatchObject({ success: { engine: "ytdlp", title: "My concert" } });
    expect(seen.find((request) => request.path === "/login.html")?.cookie).toBe("sid=letmein");
  });

  test("a playlist, a page without media, a missing page and a private host fail with reasons", async () => {
    const { resolve, close } = await lookupWith();
    const [list, plain, missing, privateHost] = [
      await resolve(address("/list.html")),
      await resolve(address("/plain.html")),
      await resolve(address("/missing.html")),
      await resolve(address("/concert.html", "private.test")),
    ];
    await close();
    expect(list).toMatchObject({ failure: { _tag: "LookupFailed", kind: "playlist" } });
    expect(plain).toMatchObject({ failure: { _tag: "LookupFailed", kind: "unsupported" } });
    expect(missing).toMatchObject({ failure: { _tag: "LookupFailed", kind: "failed" } });
    expect(JSON.stringify(missing)).toContain("404");
    expect(privateHost).toMatchObject({ failure: { _tag: "UrlRefused" } });
  });

  test("a live stream is refused with a download's words", async () => {
    const { resolve, close } = await lookupWith();
    const live = await resolve(address("/live.m3u8"));
    await close();
    expect(live).toMatchObject({
      failure: { _tag: "LookupFailed", reason: "Live streams and clips can't be downloaded yet" },
    });
  });

  test("a page that never answers is stopped after its time, with nothing left running", async () => {
    const { inspect, close } = await lookupWith({
      timeoutSeconds: 2,
      concurrent: 2,
      outputBytes: 1 << 20,
    });
    const started = Date.now();
    const found = await inspect(address("/stall.html"));
    await close();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(found).toMatchObject({
      failure: { _tag: "LookupFailed", reason: "The page took longer than 2 seconds to look up" },
    });
    expect(lookupProcesses()).toEqual([]);
    expect(lookupFolders()).toEqual([]);
  });

  test("out of time for a job, an address that is a file is still downloaded", async () => {
    const { resolve, inspect, close } = await lookupWith({
      timeoutSeconds: 2,
      concurrent: 2,
      outputBytes: 1 << 20,
    });
    const forJob = await resolve(address("/slow.bin"));
    // A person is told instead: the file is still theirs to add.
    const forPerson = await inspect(address("/slow.bin"));
    await close();
    expect(forJob).toMatchObject({
      success: { engine: "aria2", suggestedName: "slow.bin", file: { sizeBytes: 123_456 } },
    });
    expect(forPerson).toMatchObject({ failure: { _tag: "LookupFailed", kind: "failed" } });
    expect(lookupProcesses()).toEqual([]);
  });

  test("only so many previews run at once; a job's lookup is not one of them", async () => {
    const { resolve, inspect, close } = await lookupWith({
      timeoutSeconds: 3,
      concurrent: 1,
      outputBytes: 1 << 20,
    });
    const first = inspect(address("/stall.html"));
    await Bun.sleep(300);
    expect(await resolve(address("/concert.html"))).toMatchObject({ success: { engine: "ytdlp" } });
    const second = await inspect(address("/concert.html"));
    expect(second).toMatchObject({ failure: { _tag: "LookupBusy", limit: 1 } });
    await first;
    // Its slot is free again.
    expect(await inspect(address("/concert.html"))).toMatchObject({ success: { engine: "ytdlp" } });
    await close();
  });

  test("a preview holds its slot until the file's probe is over too", async () => {
    const { inspect, close } = await lookupWith({
      timeoutSeconds: 45,
      concurrent: 1,
      outputBytes: 1 << 20,
    });
    seen.length = 0;
    const first = inspect(address("/lazy.bin"));
    // The second request for it is the probe's, which is answered after a while.
    while (seen.filter(({ path }) => path === "/lazy.bin").length < 2) await Bun.sleep(20);
    expect(await inspect(address("/concert.html"))).toMatchObject({
      failure: { _tag: "LookupBusy" },
    });
    expect(await first).toMatchObject({ success: { engine: "aria2" } });
    await close();
  });

  test("an answer larger than allowed is refused", async () => {
    const { resolve, close } = await lookupWith({
      timeoutSeconds: 45,
      concurrent: 2,
      outputBytes: 64,
    });
    const found = await resolve(address("/concert.html"));
    await close();
    expect(found).toMatchObject({
      failure: { _tag: "LookupFailed", reason: "yt-dlp's answer about this page is too large" },
    });
    expect(lookupProcesses()).toEqual([]);
    expect(lookupFolders()).toEqual([]);
  });

  test("inspected, a file is probed through the guard proxy for its size, type and resuming", async () => {
    const { inspect, close } = await lookupWith();
    seen.length = 0;
    const ranged = await inspect(address("/ranged.bin"), {
      cookies: [cookie("a.test", "sid", "letmein")],
      referer: "https://from.example/page?token=secret",
      userAgent: "Test agent",
    });
    const whole = await inspect(address("/whole.bin"));
    const named = await inspect(address("/named"));
    const hop = await inspect(address("/hop"));
    const away = await inspect(address("/away"));
    await close();
    expect(ranged).toMatchObject({
      success: {
        engine: "aria2",
        file: {
          host: "a.test",
          sizeBytes: 123_456,
          contentType: "application/x-thing",
          resumable: true,
        },
        suggestedName: "ranged.bin",
        qualities: [],
      },
    });
    // yt-dlp's request, then the probe's: both with the cookie, as a download sends it.
    expect(seen.slice(0, 2)).toEqual([
      { path: "/ranged.bin", cookie: "sid=letmein" },
      { path: "/ranged.bin", cookie: "sid=letmein" },
    ]);
    expect(whole).toMatchObject({
      success: { file: { sizeBytes: 2048, contentType: "image/png", resumable: false } },
    });
    expect(named).toMatchObject({
      success: { suggestedName: "résumé.pdf", file: { sizeBytes: 10 } },
    });
    expect(hop).toMatchObject({ success: { file: { host: "a.test", sizeBytes: 123_456 } } });
    // A name without an extension is still the address's.
    expect(
      fileAnswer("https://dl.example/releases/tool-linux-arm64", unknownProbe).suggestedName,
    ).toBe("tool-linux-arm64");
    // yt-dlp's own request meets the refused host first: refused with the guard's reason.
    expect(away).toMatchObject({ failure: { _tag: "LookupFailed", kind: "failed" } });
  });

  test("a probe does not follow a redirect to a refused host, and learns nothing there", async () => {
    const proxy = await startGuardProxy(await guardFor());
    const input = { referer: null, userAgent: null, cookies: [] };
    const away = await probeFile(proxy, { ...input, url: address("/away") });
    const hop = await probeFile(proxy, { ...input, url: address("/hop") });
    await proxy.close();
    expect(away).toEqual({
      file: { host: "private.test", sizeBytes: null, contentType: null, resumable: null },
      fileName: null,
    });
    expect(hop.file).toEqual({
      host: "a.test",
      sizeBytes: 123_456,
      contentType: "application/x-thing",
      resumable: true,
    });
  });

  test("inspected, a page yt-dlp does not know is a file, and a page keeps its sizes", async () => {
    const { inspect, close } = await lookupWith();
    const plain = await inspect(address("/plain.html"));
    const page = await inspect(address("/concert.html"));
    const list = await inspect(address("/list.html"));
    await close();
    expect(plain).toMatchObject({
      success: {
        engine: "aria2",
        suggestedName: "plain.html",
        file: { host: "a.test", contentType: "text/html", sizeBytes: expect.any(Number) },
      },
    });
    expect(page).toMatchObject({
      success: { engine: "ytdlp", file: null, qualities: [{ height: 240 }] },
    });
    // A playlist is still refused, with its reason.
    expect(list).toMatchObject({ failure: { _tag: "LookupFailed", kind: "playlist" } });
  });

  test("a yt-dlp that is missing says so", async () => {
    const guard = await guardFor();
    const proxy = await startGuardProxy(guard);
    const lookup = makePageLookup(
      {
        ytdlpPath: join(root, "no-yt-dlp"),
        ffmpegPath: "ffmpeg",
        jsRuntime: null,
        cacheDir: join(root, "cache-of-a-missing-yt-dlp"),
      },
      proxy,
      guard,
    );
    const found = await Effect.runPromise(
      lookup.resolve({ url: address("/concert.html"), cookies: [] }).pipe(Effect.result),
    );
    // Asked by a person, the address is offered as a file instead, as an `auto` job takes it.
    const inspected = await Effect.runPromise(
      lookup.inspect({ url: address("/whole.bin"), cookies: [] }).pipe(Effect.result),
    );
    await proxy.close();
    expect(found).toMatchObject({ failure: { _tag: "LookupFailed", kind: "unavailable" } });
    expect(inspected).toMatchObject({
      success: { engine: "aria2", suggestedName: "whole.bin", file: { sizeBytes: 2048 } },
    });
  });
});

describe("a probe's request", () => {
  test("sends the cookies a browser would send to that address", () => {
    const url = new URL("https://dl.example.com/files/a.zip");
    const now = Date.parse("2026-12-24T00:00:00Z");
    const cookies = [
      cookie("dl.example.com", "host", "1"),
      cookie(".example.com", "domain", "2", { hostOnly: false }),
      cookie("example.com", "hostOnlyParent", "3"),
      cookie("dl.example.com", "otherPath", "4", { path: "/elsewhere" }),
      cookie("dl.example.com", "sub", "5", { path: "/files" }),
      cookie("dl.example.com", "old", "6", { expirationDate: now / 1000 - 1 }),
    ];
    expect(cookieHeader(cookies, url, now)).toBe("host=1; domain=2; sub=5");
    // A secure cookie never goes over plain HTTP.
    const secure = [cookie("dl.example.com", "s", "1", { secure: true })];
    expect(cookieHeader(secure, new URL("http://dl.example.com/"), now)).toBeNull();
    expect(cookieHeader(secure, url, now)).toBe("s=1");
  });

  test("reads the server's file name, UTF-8 first", () => {
    expect(dispositionName('attachment; filename="a b.zip"')).toBe("a b.zip");
    expect(dispositionName("attachment; filename=plain.iso")).toBe("plain.iso");
    expect(dispositionName("attachment; filename=\"x.zip\"; filename*=UTF-8''%E2%9C%93.zip")).toBe(
      "✓.zip",
    );
    expect(dispositionName("inline")).toBeNull();
    expect(dispositionName(null)).toBeNull();
  });
});
