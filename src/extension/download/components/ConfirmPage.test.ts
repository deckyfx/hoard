import { describe, expect, test } from "bun:test";
import { Effect, Layer, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { LookupFailed } from "../../../domain/Resolve.ts";
import { fakeLookup, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { Jobs } from "../../../server/ports/Jobs.ts";
import { testRuntime } from "../../../server/testing.ts";
import { COOKIE, PAGE, type Setup, testBrowser } from "../../testing.ts";
import { chosenMedia, formatDuration, isMusicSite } from "./ConfirmPage.ts";
import { DownloadWindow } from "./DownloadWindow.ts";

const role = HtmlLocator.role;
const download = role("button", { name: "Download" });
const status = role("status");
const radio = (name: string) => role("radio", { name });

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
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(role("heading", { name: "A concert" })).toExist();
        yield* window.expect(Locator.text("4:05")).toExist();
        yield* window
          .expect(Locator.inside(Locator.tag("form"), Locator.tag("img")))
          .toHaveAttribute("src", "https://i.example/concert.jpg");
        yield* window.expect(radio("Video with sound")).toBeChecked();
        // Best and five heights: a list box, Best first.
        const quality = role("combobox", { name: "Highest quality" });
        yield* window.expect(quality).toHaveValue("best");
        yield* window.expect(Locator.text("1440p and above may be saved as MKV")).toExist();
        yield* window.change(quality, "720");
        yield* window.click(role("checkbox", { name: "English" }));
        yield* window.click(role("checkbox", { name: "German (auto-generated)" }));
        yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("A concert.webm");
        yield* window.type(role("textbox", { name: "Tags" }), "music, live");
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
          fileName: "A concert.webm",
          tags: ["music", "live"],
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
          const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
          yield* window.expect(Locator.text("Auto-generated (7)")).toExist();
        }),
    ));

  test("sound only leaves the quality and subtitles out", () =>
    play({}, ({ runtime }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.click(radio("Sound only"));
        yield* window.expect(role("combobox", { name: "Highest quality" })).toBeAbsent();
        yield* window.expect(role("checkbox", { name: "English" })).toBeAbsent();
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect((yield* sent(runtime))?.media).toEqual({ kind: "audio", maxHeight: null });
      }),
    ));

  test("YouTube Music starts at Sound only", () =>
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
          const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
          yield* window.expect(radio("Sound only")).toBeChecked();
        }),
    ));

  test("a few heights are radios, Best first", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.succeed({ ...TEST_PAGE, heights: [720, 480], subtitles: [] }),
        ),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
          yield* window.expect(radio("Best")).toBeChecked();
          yield* window.click(radio("480p"));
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
          const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
          yield* window.expect(Locator.text("This address is a file")).toExist();
          yield* window.expect(radio("Video with sound")).toBeAbsent();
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
          const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
          yield* window.expect(role("alert")).toHaveText(/is a playlist/);
          yield* window.expect(download).toBeAbsent();
        }),
    ));

  test('looks the page up without cookies unless "Send cookies" is on', () =>
    play({ granted: [] }, ({ state }, lookup) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(radio("Video with sound")).toExist();
        yield* window.expect(Locator.text("may not read this site's cookies")).toExist();
        expect(lookup.asked[0]?.cookies).toEqual([]);
        expect(state.cookieReads).toBe(0);
      }),
    ));
});

describe("the page's choices", () => {
  const model = {
    kind: null,
    maxHeight: null,
    subtitles: [],
    fileName: null,
    tags: "",
    error: null,
  };

  test("drop what the lookup does not offer", () => {
    expect(
      chosenMedia(
        { ...model, maxHeight: 360, subtitles: [{ lang: "fr", auto: false }] },
        TEST_PAGE,
        PAGE.url,
      ),
    ).toEqual({ kind: "video", maxHeight: null });
    expect(
      chosenMedia({ ...model, kind: "audio" }, { ...TEST_PAGE, hasAudio: false }, PAGE.url),
    ).toEqual({ kind: "video", maxHeight: null });
  });

  test("know YouTube Music and lengths", () => {
    expect(isMusicSite("https://music.youtube.com/watch?v=1")).toBe(true);
    expect(isMusicSite("https://www.youtube.com/watch?v=1")).toBe(false);
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3725)).toBe("1:02:05");
  });
});
