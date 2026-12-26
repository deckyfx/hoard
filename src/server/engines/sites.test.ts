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

import { Effect, Layer, Stream } from "effect";

import { HostGuard, hostGuardLayer, type Lookup } from "../jobs/hostGuard.ts";
import { jobsLayerWith } from "../jobs/index.ts";
import {
  CREATOR,
  memoryCategories,
  memoryRepository,
  memorySettings,
  request,
  startJobs,
} from "../jobs/testKit.testing.ts";
import { type DownloadEngine, EngineError, type EngineRequest } from "../ports/DownloadEngine.ts";
import type { ClaimPlugin } from "../ports/Plugins.ts";
import { packageOf, programOf } from "../plugins/plugins.testing.ts";
import { inputFile } from "./aria2.ts";
import { content, findTool, MEDIA_TOOLS } from "./fixture.testing.ts";
import { startGuardProxy } from "./guardProxy.ts";
import { withSites } from "./index.ts";
import { makePageLookup } from "./lookup.ts";
import { stagingDirectory } from "./partialFiles.ts";
import { makeSites, type SiteMedia, type SiteRequest, type Sites } from "./sites.ts";
import { configFile } from "./ytdlp.ts";

setDefaultTimeout(60_000);

const { YTDLP, FFMPEG, QJS, FFPROBE, REAL } = MEDIA_TOOLS;

const root = mkdtempSync(join(tmpdir(), "hoard-sites-"));
const hls = join(root, "hls");
const cleanups: Array<() => Promise<void>> = [];
/** What the player's server was asked for. */
const seen: Array<string> = [];
let server: ReturnType<typeof Bun.serve> | undefined;
/** Whether the player's API is down. */
let down = false;

const fakeDns: Lookup = async (host) => {
  if (["player.test", "private.test"].includes(host)) return ["127.0.0.1"];
  throw new Error("ENOTFOUND");
};
const address = (path: string, host = "player.test") => `http://${host}:${server?.port}${path}`;

/**
 * Finds the video as a built-in player hides it: an API that answers only for
 * the site the player is shown on, and media only for the player itself.
 */
const RESOLVE = `
  const page = new URL(params.url);
  const id = page.pathname.split("/").at(-1);
  if (id === "private") {
    const other = await fetch("http://private.test:" + page.port + "/");
    if (!other.ok) throw new Error("no way in");
  }
  if (id === "nonsense") return { url: 1 };
  if (id === "broken") return { url: "https://%", kind: "file" };
  const api = new URL("/api/play/" + id, page);
  if (params.referer) api.searchParams.set("r", params.referer);
  const response = await fetch(api);
  if (!response.ok) throw new Error("play API answered " + response.status);
  return response.json();
`;

beforeAll(() => {
  writeFileSync(join(root, "plugin.js"), programOf(packageOf("1.0.0"), RESOLVE));
  if (REAL) {
    mkdirSync(hls);
    const made = Bun.spawnSync([
      ...[FFMPEG ?? "ffmpeg", "-loglevel", "error", "-f", "lavfi"],
      ...["-i", "testsrc=duration=3:size=320x240:rate=25", "-f", "lavfi", "-i", "sine=duration=3"],
      ...["-c:v", "libx264", "-g", "25", "-c:a", "aac", "-shortest", "-f", "hls", "-hls_time", "1"],
      ...["-hls_playlist_type", "vod", "-hls_segment_filename", join(hls, "piece%d.png")],
      join(hls, "list.m3u8"),
    ]);
    if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  }
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (incoming) => {
      const url = new URL(incoming.url);
      seen.push(url.pathname);
      const [, api] = /^\/api\/play\/(\w+)$/.exec(url.pathname) ?? [];
      if (api !== undefined) {
        if (down) return new Response("", { status: 503 });
        if (!url.searchParams.get("r")?.startsWith("http://page.test")) {
          return new Response("", { status: 403 });
        }
        const headers = { Origin: "http://player.test", Referer: "http://player.test/" };
        return Response.json(
          api === "file"
            ? { url: address("/media/v.mp4"), kind: "file", headers, title: "A film: part 1" }
            : { url: address("/media/list.txt"), kind: "hls", headers, title: "My show" },
        );
      }
      const [, file] = /^\/media\/([\w.]+)$/.exec(url.pathname) ?? [];
      if (file === undefined) return new Response("<title>Player</title>");
      if (
        incoming.headers.get("origin") !== "http://player.test" ||
        incoming.headers.get("referer") !== "http://player.test/"
      ) {
        return new Response("", { status: 403 });
      }
      if (file === "v.mp4") {
        return new Response(Buffer.from(content(5000)), {
          headers: { "content-type": "video/mp4" },
        });
      }
      const name = file === "list.txt" ? "list.m3u8" : file;
      return new Response(readFileSync(join(hls, name)), {
        headers: { "content-type": file === "list.txt" ? "text/plain" : "image/png" },
      });
    },
  });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  seen.length = 0;
  down = false;
});
afterAll(async () => {
  await server?.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const claim: ClaimPlugin = (url) =>
  URL.parse(url)?.hostname === "player.test"
    ? { id: "player", name: "Player", script: join(root, "plugin.js") }
    : null;

const guarded = async () => {
  const guard = await Effect.runPromise(
    Effect.service(HostGuard).pipe(Effect.provide(hostGuardLayer(["player.test"], fakeDns))),
  );
  const proxy = await startGuardProxy(guard);
  cleanups.push(() => proxy.close());
  return { guard, proxy, sites: makeSites(claim, proxy) };
};

const asked = (path: string, extra: Partial<SiteRequest> = {}): SiteRequest => ({
  url: address(path),
  referer: "http://page.test/",
  userAgent: "Chrome",
  cookies: [],
  ...extra,
});

describe("asking a plugin", () => {
  test("gives the media, with the plugin's headers over the job's", async () => {
    const { sites } = await guarded();
    expect(await Effect.runPromise(sites.find(asked("/e/show")))).toEqual({
      url: address("/media/list.txt"),
      // No id of its own, so its address.
      identity: JSON.stringify(["player", null, `player.test:${server?.port}/media/list.txt`]),
      kind: "hls",
      referer: "http://player.test/",
      userAgent: "Chrome",
      cookies: [],
      headers: { Origin: "http://player.test" },
      plugin: "Player",
      fileName: "My show",
    });
    // A file keeps its ending, and the title becomes a safe name.
    expect(await Effect.runPromise(sites.find(asked("/e/file")))).toMatchObject({
      fileName: expect.stringMatching(/^A film.* part 1\.mp4$/),
    });
  });

  test("is not done for other addresses", async () => {
    const { sites } = await guarded();
    expect(sites.claims("http://a.test/")).toBe(false);
    expect(await Effect.runPromise(sites.find(asked("/", { url: "http://a.test/" })))).toBeNull();
  });

  test("tells whose failure it is", async () => {
    const { sites } = await guarded();
    const reason = (one: SiteRequest) =>
      Effect.runPromise(
        sites.find(one).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        ),
      );
    expect(await reason(asked("/e/show", { referer: null }))).toBe("Player: play API answered 403");
    expect(await reason(asked("/e/nonsense"))).toBe(
      "Player: Its answer is not one Hoard understands",
    );
    expect(await reason(asked("/e/broken"))).toBe(
      "Player: Its answer is not one Hoard understands",
    );
    // The guard's own words, as for a download.
    expect(await reason(asked("/e/private"))).toContain("private.test");
    expect(seen).not.toContain("/");
  });
});

describe("a download of an address a plugin is for", () => {
  const job: EngineRequest = {
    jobId: "job-1",
    url: "http://player.test/e/1",
    engine: "ytdlp",
    media: { kind: "video", maxHeight: null },
    directory: "",
    fileName: null,
    referer: null,
    userAgent: null,
    cookies: [],
    speedLimit: null,
  };
  const found: SiteMedia = {
    url: "http://cdn.test/list.txt",
    kind: "hls",
    referer: "http://player.test/",
    userAgent: null,
    cookies: [],
    headers: { Origin: "http://player.test" },
    plugin: "Player",
    identity: "one",
    fileName: "My show",
  };

  beforeAll(() => void Object.assign(job, { directory: mkdtempSync(join(root, "sites-")) }));

  const run = async (
    media: SiteMedia | null,
    change: Partial<EngineRequest> = {},
    attempt: Stream.Stream<never, EngineError> = Stream.empty,
  ) => {
    const got: Array<EngineRequest> = [];
    const unused = () => Effect.die("not used here");
    const engine: DownloadEngine["Service"] = {
      download: (one) => (got.push(one), attempt),
      completed: unused,
      publish: unused,
      discard: unused,
    };
    const sites: Sites = { claims: () => media !== null, find: () => Effect.succeed(media) };
    let failed = null as string | null;
    const failure = await Effect.runPromise(
      withSites(engine, sites, {
        check: async (host) =>
          host === "private.test"
            ? { status: "refused", reason: `${host} is private` }
            : { status: "allowed", addresses: ["127.0.0.1"] },
      })
        .download({ ...job, ...change }, () => {})
        .pipe(
          Stream.runDrain,
          Effect.match({
            onSuccess: () => null,
            onFailure: ({ _tag, reason }) => {
              failed = _tag;
              return reason;
            },
          }),
        ),
    );
    return { got, failure, failed };
  };

  test("fetches the media, under the person's name for it if they gave one", async () => {
    expect((await run(found)).got).toEqual([
      {
        ...job,
        url: found.url,
        referer: found.referer,
        headers: found.headers,
        fileName: "My show",
      },
    ]);
    expect((await run(found, { fileName: "Mine.mp4" })).got[0]?.fileName).toBe("Mine.mp4");
  });

  test("is as before when no plugin is for it", async () => {
    expect((await run(null)).got).toEqual([job]);
  });

  test("a stream is never saved as its list's text", async () => {
    const { got, failure } = await run(found, { engine: "aria2", media: null });
    expect(got).toEqual([]);
    expect(failure).toStartWith("Player found a video stream");
  });

  test("a stopped download goes on only with the media it began", async () => {
    const change = { jobId: "job-2" };
    const staging = stagingDirectory(job.directory, change.jobId);
    const partial = join(staging, "v.mp4");
    const begin = () => {
      mkdirSync(staging, { recursive: true });
      writeFileSync(partial, "part");
    };
    await run(found, change);
    begin();
    await run({ ...found, url: "http://cdn.test/list.txt?token=new" }, change);
    expect(existsSync(partial)).toBe(true);
    await run({ ...found, identity: "two" }, change);
    expect(existsSync(partial)).toBe(false);
    // The plugin was turned off: the job's own address is another file.
    begin();
    await run(null, change);
    expect(existsSync(partial)).toBe(false);
    begin();
    await run(null, change);
    expect(existsSync(partial)).toBe(true);
  });

  test("another media on a refused host deletes nothing", async () => {
    const change = { jobId: "job-4" };
    const staging = stagingDirectory(job.directory, change.jobId);
    await run(found, change);
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "v.mp4"), "part");
    const moved = { ...found, url: "http://private.test/v", identity: "two" };
    const { got, failed, failure } = await run(moved, change);
    expect(got).toEqual([]);
    expect(failed).toBe("ResumableFailure");
    expect(failure).toContain("private");
    expect(existsSync(join(staging, "v.mp4"))).toBe(true);
  });

  test("a refusal keeps what an earlier attempt fetched", async () => {
    const change = { jobId: "job-3" };
    const refused = Stream.fail(new EngineError({ reason: "private.test is private" }));
    const tags: Array<string> = [];
    const attempt = () => run(found, change, refused).then(({ failed }) => tags.push(failed ?? ""));
    await attempt();
    const staging = stagingDirectory(job.directory, change.jobId);
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "v.mp4"), "part");
    await attempt();
    expect(tags).toEqual(["EngineError", "ResumableFailure"]);
  });

  test("the headers reach both programs, and not on a command line", () => {
    const one = { ...job, headers: found.headers };
    expect(new TextDecoder().decode(inputFile(one, null, "u", "p"))).toContain(
      "\n  header=Origin: http://player.test\n",
    );
    expect(configFile(one, "http://p")).toContain("--add-header 'Origin:http://player.test'\n");
  });
});

/** Hoard's jobs with the plugin, over the real programs. */
const startWithPlugin = () => {
  const downloadDir = mkdtempSync(join(root, "downloads-"));
  const jobs = startJobs(
    jobsLayerWith(
      {
        downloadDir,
        secret: "test-secret-test-secret-test-secret",
        aria2cPath: Bun.env["ARIA2C_PATH"] ?? findTool("aria2/aria2c", "aria2c") ?? "aria2c",
        ytdlp: {
          ytdlpPath: YTDLP ?? "yt-dlp",
          ffmpegPath: FFMPEG ?? "ffmpeg",
          jsRuntime: QJS === null ? null : { engine: "quickjs", path: QJS },
          cacheDir: join(root, "cache"),
        },
        allowedHosts: ["player.test"],
        claimPlugin: claim,
      },
      { lookup: fakeDns, retryWaitSeconds: 0 },
    ).pipe(
      Layer.provide(memoryRepository().layer),
      Layer.provide(memorySettings({ sortIntoFolders: false }).layer),
      Layer.provide(memoryCategories().layer),
    ),
  );
  cleanups.push(jobs.dispose);
  const download = async (path: string, extra: Parameters<typeof request>[1] = {}) => {
    const { id } = await jobs.run((service) =>
      service.create(request(address(path), { referer: "http://page.test/", ...extra }), CREATOR),
    );
    return jobs.until(id, ({ state }) => state === "done" || state === "failed");
  };
  const files = () => readdirSync(downloadDir).filter((name) => !name.startsWith("."));
  return { downloadDir, download, files };
};

describe.skipIf(!REAL)("with the real yt-dlp", () => {
  test("a lookup shows the video behind the player, under its title", async () => {
    const { guard, proxy, sites } = await guarded();
    const lookup = makePageLookup(
      {
        ytdlpPath: YTDLP ?? "yt-dlp",
        ffmpegPath: FFMPEG ?? "ffmpeg",
        jsRuntime: null,
        cacheDir: join(root, "cache"),
      },
      proxy,
      guard,
      { sites },
    );
    expect(
      await Effect.runPromise(
        lookup.inspect({ url: address("/e/show"), referer: "http://page.test/", cookies: [] }),
      ),
    ).toMatchObject({ engine: "ytdlp", title: "My show", suggestedName: "My show.mp4" });
  });

  test("a hidden stream is downloaded whole, though the job was sent as a plain file", async () => {
    const { downloadDir, download, files } = startWithPlugin();
    const job = await download("/e/show", { engine: "aria2" });
    expect(job).toMatchObject({ state: "done", error: null });
    expect(files()).toEqual(["My show.mp4"]);
    const probe = Bun.spawnSync([
      ...[FFPROBE ?? "ffprobe", "-v", "error", "-show_entries", "stream=codec_type"],
      ...["-of", "csv=p=0", join(downloadDir, "My show.mp4")],
    ]);
    expect(probe.stdout.toString().trim().split("\n").toSorted()).toEqual(["audio", "video"]);
  });

  test("a plain file behind the player goes to aria2", async () => {
    const { downloadDir, download, files } = startWithPlugin();
    expect(await download("/e/file")).toMatchObject({ state: "done", engine: "aria2" });
    const [name = ""] = files();
    expect(name).toEndWith(".mp4");
    expect(readFileSync(join(downloadDir, name)).equals(Buffer.from(content(5000)))).toBe(true);
  });

  test("a plugin that finds nothing fails the job with its words", async () => {
    down = true;
    const { download, files } = startWithPlugin();
    expect(await download("/e/show")).toMatchObject({
      state: "failed",
      error: "Player: play API answered 503",
    });
    expect(files()).toEqual([]);
  });
});
