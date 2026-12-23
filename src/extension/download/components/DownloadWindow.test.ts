import { describe, expect, test } from "bun:test";
import { Effect, Layer, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { Jobs } from "../../../server/ports/Jobs.ts";
import { PENDING, SAVED, testBrowser, type Setup } from "../../testing.ts";
import { DownloadWindow, windowProps } from "./DownloadWindow.ts";

const role = HtmlLocator.role;
const name = role("textbox", { name: "File name" });
const tags = role("textbox", { name: "Tags" });
const download = role("button", { name: "Download" });
const status = role("status");

/** Runs a test over a fake browser and the real server app in memory. */
const play = <E>(
  setup: Setup,
  program: (
    browser: ReturnType<typeof testBrowser>,
  ) => Effect.Effect<
    void,
    E,
    Layer.Success<ReturnType<typeof testBrowser>["layer"]> | TestHost.TestHost | Scope.Scope
  >,
) => {
  const browser = testBrowser(setup);
  return Effect.runPromise(
    program(browser).pipe(
      Effect.provide(
        browser.layer.pipe(
          Layer.provideMerge(TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()))),
        ),
      ),
      Effect.scoped,
    ),
  );
};

test("reads the step from the window's address", () => {
  expect(windowProps("?pending=a")).toEqual({ pendingId: "a", jobId: null });
  expect(windowProps("?job=b")).toEqual({ pendingId: null, jobId: "b" });
  expect(windowProps("")).toEqual({ pendingId: null, jobId: null });
});

describe("DownloadWindow", () => {
  test("confirms, then follows, pauses, resumes and removes in the same window", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(name).toHaveValue("report.pdf");
        yield* window.type(name, "q3.pdf");
        yield* window.type(tags, "work, pdf");
        yield* window.click(download);

        yield* window.expect(status).toHaveText("Queued");
        expect(state.shown).toHaveLength(1);
        expect(state.pending.size).toBe(0);

        // The fake server's stream ends after one event, so the window polls.
        yield* window.expect(Locator.text("Updating every second")).toExist();
        yield* window.click(role("button", { name: "Pause" }));
        yield* TestClock.adjust("1 second");
        yield* window.expect(status).toHaveText("Paused");
        yield* window.click(role("button", { name: "Resume" }));
        yield* TestClock.adjust("1 second");
        yield* window.expect(status).toHaveText("Queued");
        yield* window.click(role("button", { name: "Remove" }));
        yield* TestClock.adjust("1 second");
        // The job is gone from the server: the window says so, with nothing left to control.
        yield* window.expect(status).toHaveText("Removed");
        yield* window.expect(role("button", { name: "Remove" })).toBeAbsent();
      }),
    ));

  test("says why the server refused, and keeps the form", () =>
    play({ settings: null }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(Locator.text("in the settings first")).toExist();
        yield* window.click(download);
        yield* window.expect(role("alert")).toHaveText(/in the settings first/);
        yield* window.expect(name).toExist();
        yield* window.click(role("button", { name: "Settings" }));
        expect(state.settingsOpened).toBe(1);
        expect(state.pending.size).toBe(1);
      }),
    ));

  test('reads cookies only with the all-sites grant of "Send cookies"', () =>
    play({ granted: ["https://files.example.com/*"] }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        // Access to this one host, such as the server's, is not consent.
        expect(state.cookieReads).toBe(0);
      }),
    ));

  test("reads no cookies when saved with cookies off, though Chrome still grants all sites", () =>
    play({ settings: { ...SAVED, cookies: false } }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect(state.cookieReads).toBe(0);
      }),
    ));

  test('reads cookies when "Send cookies" is on', () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect(state.cookieReads).toBe(1);
      }),
    ));

  test("warns when the site's cookies can't be read", () =>
    play({ granted: [] }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(Locator.text("may not read this site's cookies")).toExist();
      }),
    ));

  test("refuses media the page builds itself", () =>
    play({ pending: { p1: { ...PENDING, url: "blob:https://a.example/1" } } }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(role("alert")).toHaveText(/only download web addresses/);
        yield* window.expect(download).toBeAbsent();
      }),
    ));

  test("says so when nothing is waiting", () =>
    play({ pending: {} }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(Locator.text("Nothing is waiting here")).toExist();
      }),
    ));

  test("confirms with icon and text, and keeps Settings as plain text", () =>
    play({}, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null });
        yield* window.expect(download).toHaveAttribute("type", "submit");
        yield* window.expect(download).toHaveAttribute("title", false);
        yield* window.expect(Locator.inside(download, Locator.tag("svg"))).toExist();
        const settings = role("button", { name: "Settings" });
        yield* window.expect(Locator.inside(settings, Locator.tag("svg"))).toBeAbsent();
      }),
    ));

  test("lists recent jobs from the toolbar and reopens one", () =>
    play({}, ({ runtime, state }) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          runtime.runPromise(
            Jobs.use((jobs) =>
              jobs.create(
                { url: "https://a.example/old.zip", tags: [], cookies: [] },
                { createdBy: "laptop", createdByKeyId: 1 },
              ),
            ),
          ),
        );
        const window = yield* HtmlPlay.make(DownloadWindow, { pendingId: null, jobId: null });
        // A row's button is an icon, named and explained by its label.
        const show = role("button", { name: "Show old.zip" });
        yield* window.expect(show).toHaveAttribute("title", "Show old.zip");
        yield* window.expect(Locator.inside(show, Locator.tag("svg"))).toExist();
        yield* window.click(show);
        yield* window.expect(status).toHaveText("Queued");
        yield* window.expect(role("progressbar", { name: "Download progress" })).toExist();
        // The address now names the job, so a refresh stays on it.
        expect(state.shown).toHaveLength(1);
      }),
    ));
});
