import { describe, expect, test } from "bun:test";
import { Effect, Layer, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { LookupFailed } from "../../../domain/Resolve.ts";
import { fakeLookup, TEST_FILE, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { Jobs } from "../../../server/ports/Jobs.ts";
import { testRuntime } from "../../../server/testing.ts";
import { COOKIE, PAGE, type Setup, testBrowser } from "../../testing.ts";
import { ConfirmPageMessage, ConfirmPageNoDeps, GiveBack } from "./ConfirmPage.ts";
import { DownloadWindow } from "./DownloadWindow.ts";

const role = HtmlLocator.role;
const download = role("button", { name: /^(Download|Start)/ });
const status = role("status");
const radio = (name: string | RegExp) => role("radio", { name });

/** Runs a test of a page waiting under `p1`, over a fake browser and the real server app in memory. */
const play = <E>(
  setup: Setup & { readonly lookup?: ReturnType<typeof fakeLookup> },
  program: (
    browser: ReturnType<typeof testBrowser>,
    lookup: ReturnType<typeof fakeLookup>,
  ) => Effect.Effect<
    void,
    E,
    Layer.Success<ReturnType<typeof testBrowser>["layer"]> | TestHost.TestHost | Scope.Scope
  >,
) => {
  const lookup = setup.lookup ?? fakeLookup();
  const browser = testBrowser({
    pending: { p1: PAGE },
    runtime: testRuntime(undefined, undefined, lookup.layer),
    ...setup,
  });
  return Effect.runPromise(
    program(browser, lookup).pipe(
      Effect.provide(
        browser.layer.pipe(
          Layer.provideMerge(TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()))),
        ),
      ),
      Effect.scoped,
    ),
  );
};

/** The job the server was sent last. */
const sent = (runtime: ReturnType<typeof testBrowser>["runtime"]) =>
  Effect.promise(() => runtime.runPromise(Jobs.use((jobs) => jobs.list))).pipe(
    Effect.map((jobs) => jobs[0]),
  );

describe("ConfirmPage", () => {
  test("shows the page's title, picture and length, and sends the choices made", () =>
    play({}, ({ runtime, state }, lookup) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(role("heading", { name: "A concert" })).toExist();
        yield* window.expect(Locator.text("4:05")).toExist();
        yield* window
          .expect(Locator.inside(Locator.tag("form"), Locator.tag("img")))
          .toHaveAttribute("src", "https://i.example/concert.jpg");
        yield* window.expect(radio("Video")).toBeChecked();
        // As the dashboard offers it: the tallest MP4 first, each height with its size.
        yield* window.expect(radio(/^1080p/)).toBeChecked();
        yield* window.expect(radio("2160p MKV · ~1.8 GB")).toExist();
        yield* window.expect(role("button", { name: "Download 1080p MP4" })).toExist();
        yield* window.expect(Locator.text("1440p and above may be saved as MKV")).toExist();
        yield* window.click(radio(/^720p/));
        yield* window.click(role("checkbox", { name: "English" }));
        yield* window.click(role("checkbox", { name: "German (auto-generated)" }));
        yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("A concert");
        // Suggested from what is saved; another one can be picked.
        const category = role("combobox", { name: "Category" });
        yield* window.expect(category).toHaveValue("video");
        yield* window.click(radio("Audio only"));
        yield* window.expect(category).toHaveValue("music");
        yield* window.click(radio("Video"));
        yield* window.change(category, "documents");
        yield* window.click(download);

        yield* window.expect(status).toHaveText("Queued");
        expect(yield* sent(runtime)).toMatchObject({
          url: "https://www.youtube.com/watch?v=abc",
          engine: "ytdlp",
          media: {
            kind: "video",
            maxHeight: 720,
            subtitles: [
              { lang: "en", auto: false },
              { lang: "de", auto: true },
            ],
          },
          fileName: "A concert",
          category: "documents",
        });
        // The lookup went with what reaches the site, cookies too: "Send cookies" is on.
        expect(lookup.asked).toEqual([
          {
            url: "https://www.youtube.com/watch?v=abc",
            referer: "https://www.youtube.com/",
            userAgent: "TestBrowser/1.0",
            cookies: [COOKIE],
          },
        ]);
        expect(state.pending.size).toBe(0);
      }),
    ));

  test("the suggestion is sent as shown, but not Other, which the server may know better", () =>
    play(
      { lookup: fakeLookup(() => Effect.succeed({ ...TEST_FILE, suggestedName: "get" })) },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          const category = role("combobox", { name: "Category" });
          yield* window.expect(category).toHaveValue("other");
          yield* window.type(role("textbox", { name: "File name" }), "notes.pdf");
          yield* window.expect(category).toHaveValue("documents");
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* sent(runtime)).toMatchObject({ category: "documents" });
        }),
    ));

  test("many automatic subtitles are folded away", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.succeed({
            ...TEST_PAGE,
            subtitles: ["de", "fr", "es", "it", "nl", "pl", "sv"].map((lang) => ({
              lang,
              name: lang,
              auto: true,
            })),
          }),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.text("Auto-generated (7)")).toExist();
        }),
    ));

  test("sound only leaves the quality and subtitles out", () =>
    play({}, ({ runtime }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(radio("Audio only"));
        yield* window.expect(radio(/^1080p/)).toBeAbsent();
        yield* window.expect(role("checkbox", { name: "English" })).toBeAbsent();
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect((yield* sent(runtime))?.media).toEqual({ kind: "audio", maxHeight: null });
      }),
    ));

  test("YouTube Music starts at Audio only", () =>
    play(
      {
        pending: {
          p1: {
            ...PAGE,
            url: "https://music.youtube.com/watch?v=x",
            pageUrl: "https://music.youtube.com/watch?v=x",
          },
        },
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(radio("Audio only")).toBeChecked();
        }),
    ));

  test("without subtitles there is no such choice", () =>
    play(
      {
        lookup: fakeLookup(() => Effect.succeed({ ...TEST_PAGE, subtitles: [] })),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.click(radio(/^480p/));
          yield* window.expect(role("group", { name: "Subtitles" })).toBeAbsent();
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect((yield* sent(runtime))?.media).toEqual({ kind: "video", maxHeight: 480 });
        }),
    ));

  test("a page that is a file is offered as one", () =>
    play(
      {
        pending: {
          p1: {
            ...PAGE,
            url: "https://files.example/get/file.bin",
            pageUrl: "https://files.example/get/file.bin",
          },
        },
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.text("Resumable")).toExist();
          yield* window.expect(radio("Video")).toBeAbsent();
          yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("file.bin");
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* sent(runtime)).toMatchObject({ engine: "aria2", media: null });
        }),
    ));

  test("says why a page could not be looked up", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.fail(
            new LookupFailed({
              kind: "playlist",
              reason: "This address is a playlist. Send the page of one of its videos instead.",
            }),
          ),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("alert")).toHaveText(/is a playlist/);
          yield* window.expect(download).toBeAbsent();
          // Only a link may be taken as a file instead.
          yield* window.expect(role("button", { name: "Download as a file" })).toBeAbsent();
          yield* window.expect(role("button", { name: "Try again" })).toExist();
        }),
    ));

  test('looks the page up without cookies unless "Send cookies" is on', () =>
    play({ granted: [] }, ({ state }, lookup) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(radio("Video")).toExist();
        yield* window.expect(Locator.text("may not read this site's cookies")).toExist();
        expect(lookup.asked[0]?.cookies).toEqual([]);
        expect(state.cookieReads).toBe(0);
      }),
    ));

  test("a link is looked up too: a video's page gets the choices, one that fails can be a file", () => {
    let broken = true;
    const link = { ...PAGE, kind: "link" as const, url: "https://video.example/watch/clip" };
    return play(
      {
        pending: { p1: link },
        lookup: fakeLookup(() =>
          broken
            ? Effect.fail(new LookupFailed({ kind: "failed", reason: "The site was too slow." }))
            : Effect.succeed(TEST_PAGE),
        ),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("alert")).toHaveText(/too slow/);
          yield* window.expect(role("button", { name: "Download as a file" })).toExist();
          broken = false;
          yield* window.click(role("button", { name: "Try again" }));
          yield* window.expect(radio(/^1080p/)).toBeChecked();
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* sent(runtime)).toMatchObject({
            engine: "ytdlp",
            media: { maxHeight: 1080 },
          });
        }),
    );
  });

  test("an address that is only a web page says what would be saved", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.succeed({
            ...TEST_FILE,
            file: { host: "a.example", sizeBytes: null, contentType: "text/html", resumable: null },
          }),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.text("This is a web page", { exact: false })).toExist();
        }),
    ));

  test("a stream is named after its page, and its subtitle files are saved beside the video", () =>
    play(
      {
        pending: {
          p1: {
            kind: "stream",
            url: "https://cdn.example/v/master.m3u8?t=1",
            pageUrl: "https://films.example/watch/7?session=1",
            frameUrl: "https://player.example",
            storeId: "0",
            partitionKey: null,
            title: "A film / part 1",
            subtitles: [
              {
                url: "https://cdn.example/s/en.vtt",
                format: "vtt",
                frameUrl: null,
                partitionKey: null,
              },
              {
                url: "https://cdn.example/s/de.vtt",
                format: "vtt",
                frameUrl: null,
                partitionKey: null,
              },
            ],
          },
        },
        lookup: fakeLookup(() => Effect.succeed({ ...TEST_PAGE, title: "master" })),
      },
      ({ runtime }, lookup) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("heading", { name: "A film _ part 1" })).toExist();
          yield* window
            .expect(role("textbox", { name: "File name" }))
            .toHaveValue("A film _ part 1");
          yield* window.expect(role("checkbox", { name: "en.vtt" })).toBeChecked();
          yield* window.click(role("checkbox", { name: "de.vtt" }));
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");

          const jobs = yield* Effect.promise(() =>
            runtime.runPromise(Jobs.use((service) => service.list)),
          );
          expect(jobs).toHaveLength(2);
          expect(jobs.find((job) => job.engine === "aria2")).toMatchObject({
            url: "https://cdn.example/s/en.vtt",
            fileName: "A film _ part 1.en.vtt",
            category: "video",
          });
          expect(jobs.find((job) => job.engine === "ytdlp")).toMatchObject({
            url: "https://cdn.example/v/master.m3u8?t=1",
            category: "video",
          });
          // It refers as the player's frame that loaded it, by origin alone.
          expect(lookup.asked[0]?.referer).toBe("https://player.example/");
        }),
    ));
});

describe("A download taken over from Chrome", () => {
  const CAUGHT = {
    kind: "link",
    url: "https://files.example.com/get?id=1",
    pageUrl: "https://example.com/",
    frameUrl: null,
    storeId: "0",
    partitionKey: null,
    title: "report.pdf",
    caught: true,
  } as const;
  const back = role("button", { name: "Let Chrome download it" });

  test("can go back to Chrome", () =>
    play({ pending: { p1: CAUGHT } }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(download).toExist();
        yield* window.click(back);
        expect(state.savedInBrowser).toEqual([CAUGHT.url]);
        expect(state.pending.size).toBe(0);
        expect(state.closed).toBe(true);
      }),
    ));

  test("can't be sent to Hoard while it goes back", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          suggestedName: CAUGHT.title,
          subtitleFiles: [],
          caught: true,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("lookup", TEST_FILE);
        s.expect(download).toHaveAttribute("disabled", false);
        s.click(back);
        s.expectExact(GiveBack.make({ pendingId: "p1", url: CAUGHT.url }));
        s.expect(download).toBeDisabled();
        s.resolve(GiveBack, ConfirmPageMessage.FailedGiveBack({ reason: "Chrome said no" }));
        s.expect(download).toHaveAttribute("disabled", false);
      }),
    ));

  test("keeps Chrome's name when it can't be looked up", () =>
    play(
      {
        pending: { p1: CAUGHT },
        lookup: fakeLookup(() =>
          Effect.fail(new LookupFailed({ kind: "failed", reason: "No answer" })),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(back).toExist();
          yield* window.click(role("button", { name: "Download as a file" }));
          yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("report.pdf");
        }),
    ));

  test("a link sent by hand has no way back to Chrome", () =>
    play({}, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(download).toExist();
        yield* window.expect(back).toBeAbsent();
      }),
    ));
});
