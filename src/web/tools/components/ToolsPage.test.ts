import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import { ApiError } from "../../../domain/ApiError.ts";
import type { Job } from "../../../domain/Job.ts";
import type { ToolInfo } from "../../../domain/Tools.ts";
import { TEST_TOOLS } from "../../../server/testing.ts";
import { App } from "../../App.ts";
import { AppRoute } from "../../routes.ts";
import { settingsSections } from "../../shell/Nav.ts";
import { eventually, type ServerSetup, testServer } from "../../testing.ts";
import { ToolsEvents, ToolsPage, ToolsPageNoDeps } from "./ToolsPage.ts";

const role = HtmlLocator.role;
const link = (name: string) => role("link", { name });
const card = role("region", { name: "Direct downloads & torrents: aria2" });
const inCard = (locator: Locator.Locator) => Locator.inside(card, locator);

/** aria2 as the image has it, working. */
const OK: ToolInfo = TEST_TOOLS[0]!;

/** aria2 set by its variable, with nothing at that path. */
const MISSING: ToolInfo = {
  ...OK,
  version: null,
  status: "missing",
  reason: "Nothing found at /opt/aria2c.",
  source: "env",
};

/** aria2 that is there but prints something else. */
const BROKEN: ToolInfo = {
  ...OK,
  version: null,
  status: "broken",
  reason: '/usr/bin/aria2c printed an unrecognised version: "curl 8.0".',
};

const scene = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

/** The page with the EJS choice saved as QuickJS-NG and `jobs` as the downloads. */
const page = (jobs: ReadonlyArray<Job> = []) =>
  HtmlScene.make(ToolsPageNoDeps, {}).pipe(
    Effect.map((s) => s.loaded("ejs", { engine: "quickjs" }).loaded("jobs", jobs)),
  );

describe("Tools: the page", () => {
  test("says it is loading until the list arrives", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.expect(role("heading", { name: "Tools", level: 1 }))
          .toExist()
          .expect(Locator.text("Loading tools…"))
          .toExist()
          .expect(card)
          .toBeAbsent()
          .keepPending("tools");
      }),
    ));

  test("says a program found on the PATH is not the image's, nor updated with it", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [{ ...OK, source: "path" }])
          .expect(inCard(Locator.text("Found on the PATH")))
          .toExist()
          .expect(inCard(Locator.text("From the Hoard image")))
          .toBeAbsent()
          .expect(inCard(Locator.text("Updated with the Hoard image.")))
          .toBeAbsent();
      }),
    ));

  test("shows a working program's role, version and source, and how it is updated", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [OK])
          .expect(Locator.text("Loading tools…"))
          .toBeAbsent()
          .expect(inCard(role("heading", { name: "Direct downloads & torrents: aria2", level: 2 })))
          .toExist()
          .expect(inCard(Locator.text("Direct downloads & torrents")))
          .toExist()
          .expect(inCard(Locator.attr("data-version")))
          .toHaveText("1.37.0")
          .expect(inCard(Locator.text("From the Hoard image")))
          .toExist()
          .expect(inCard(Locator.text("Working")))
          .toExist()
          .expect(inCard(Locator.text("Updated with the Hoard image.")))
          .toExist()
          .expect(inCard(Locator.text("Not found.", { exact: false })))
          .toBeAbsent();
      }),
    ));

  test("lists the four programs, each with its own card; a missing one says why", () => {
    const ytdlpMissing: ToolInfo = {
      ...TEST_TOOLS[1]!,
      version: null,
      status: "missing",
      reason: "Nothing found at /opt/hoard/tools/yt-dlp/yt-dlp.",
      release: null,
    };
    const PURPOSE: Readonly<Record<string, string>> = {
      aria2: "Direct downloads & torrents",
      "yt-dlp": "Streaming sites",
      ffmpeg: "Audio & video tools",
      "QuickJS-NG": "EJS engine",
    };
    const cardOf = (name: string) => role("region", { name: `${PURPOSE[name]}: ${name}` });
    const within = (name: string, locator: Locator.Locator) =>
      Locator.inside(cardOf(name), locator);
    return scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [TEST_TOOLS[0]!, ytdlpMissing, TEST_TOOLS[2]!, TEST_TOOLS[3]!])
          .expect(role("heading", { level: 2 }))
          .toHaveCount(4)
          .expect(within("ffmpeg", Locator.text("Audio & video tools")))
          .toExist()
          .expect(within("ffmpeg", Locator.attr("data-version")))
          .toHaveText("N-130592-g2f9b44c128-20261223")
          .expect(within("ffmpeg", Locator.attr("data-release")))
          .toHaveText("autobuild-2026-12-23-12-40, published 2026-12-23")
          .expect(within("QuickJS-NG", Locator.text("EJS engine")))
          .toExist()
          .expect(within("QuickJS-NG", Locator.attr("data-release")))
          .toHaveText("v0.19.0, published 2026-12-23")
          .expect(within("QuickJS-NG", Locator.text("From the Hoard image")))
          .toExist()
          .expect(within("QuickJS-NG", Locator.text("Working")))
          .toExist()
          .expect(within("yt-dlp", Locator.text("Streaming sites")))
          .toExist()
          .expect(within("yt-dlp", Locator.text("Missing")))
          .toExist()
          .expect(
            within(
              "yt-dlp",
              Locator.text("Not found. Nothing found at /opt/hoard/tools/yt-dlp/yt-dlp."),
            ),
          )
          .toExist()
          .expect(within("yt-dlp", Locator.attr("data-release")))
          .toBeAbsent()
          .expect(within("yt-dlp", Locator.text("None recorded")))
          .toExist()
          // aria2 has no release of its own (apt) and follows the image; the others say nothing
          // about updates yet.
          .expect(within("aria2", Locator.attr("data-release")))
          .toBeAbsent()
          .expect(within("aria2", Locator.text("Debian package")))
          .toExist()
          .expect(Locator.text("Updated with the Hoard image."))
          .toHaveCount(1)
          .expect(within("aria2", Locator.text("Updated with the Hoard image.")))
          .toExist();
      }),
    );
  });

  test("a missing program says why, and names the variable that set its path", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [MISSING])
          .expect(inCard(Locator.attr("data-version")))
          .toHaveText("Unknown")
          .expect(inCard(Locator.text("Set by ARIA2C_PATH")))
          .toExist()
          .expect(inCard(Locator.text("Missing")))
          .toExist()
          .expect(inCard(Locator.text("Not found. Nothing found at /opt/aria2c.")))
          .toExist()
          .expect(inCard(Locator.text("Working")))
          .toBeAbsent()
          // Set by its variable, it is the operator's copy: the image does not update it.
          .expect(inCard(Locator.text("Updated with the Hoard image.")))
          .toBeAbsent();
      }),
    ));

  test("aria2 found on the PATH says so, and not that it updates with the image", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [{ ...OK, source: "path" }])
          .expect(inCard(Locator.text("Found on the PATH")))
          .toExist()
          .expect(inCard(Locator.text("From the Hoard image")))
          .toBeAbsent()
          .expect(inCard(Locator.text("Updated with the Hoard image.")))
          .toBeAbsent();
      }),
    ));

  test("a broken program says why", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [BROKEN])
          .expect(inCard(Locator.text("Broken")))
          .toExist()
          .expect(
            inCard(
              Locator.text(
                'Does not run. /usr/bin/aria2c printed an unrecognised version: "curl 8.0".',
              ),
            ),
          )
          .toExist()
          .expect(inCard(Locator.text("From the Hoard image")))
          .toExist();
      }),
    ));

  test("a list that fails says so in plain words", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loadFailed("tools", new ApiError({ status: 500, reason: "The server hit an error." }))
          .expect(role("alert"))
          .toHaveText("The server hit an error.")
          .expect(Locator.text("Loading tools…"))
          .toBeAbsent();
      }),
    ));
});

describe("Tools: the sign-in", () => {
  test("a 401 tells the parent the sign-in is gone; another failure does not", () => {
    const s = Story.start(ToolsPageNoDeps, {}).loadFailed(
      "tools",
      new ApiError({ status: 401, reason: "Your sign-in has ended. Sign in again." }),
    );
    expect(s.current.emitted).toEqual([ToolsEvents.LostSession()]);

    const down = Story.start(ToolsPageNoDeps, {}).loadFailed(
      "tools",
      new ApiError({ status: 500, reason: "Down" }),
    );
    expect(down.current.emitted).toEqual([]);
  });
});

type Server = ReturnType<typeof testServer>;

const mountApp = HtmlPlay.make(App, Router.props(AppRoute));

/** Runs `program` against the real app in memory, signed in. */
const run = <E>(
  setup: ServerSetup,
  program: (server: Server) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.promise(() => server.signIn()).pipe(
      Effect.andThen(program(server)),
      Effect.provide(server.layer),
      Effect.scoped,
    ),
  );
};

describe("Tools: in the dashboard", () => {
  test("is listed among the settings pages", () => {
    const settings = settingsSections(AppRoute.Tools(), { keys: null });
    expect(
      settings
        .flatMap((section) => section.items)
        .map((item) => [item.label, item.icon, item.current]),
    ).toEqual([
      ["Speed & queue", "limit", false],
      ["Categories", "categories", false],
      ["Browser capture", "download", false],
      ["API keys", "key", false],
      ["Tools", "tools", true],
      ["Plugins", "plugin", false],
      ["Plugin market", "market", false],
      ["About", "about", false],
    ]);
  });

  test("Settings links to it, and it lists the server's tools", () =>
    run({ url: "/settings/tools", tools: [MISSING] }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(role("heading", { name: "Tools", level: 1 })).toExist());
        const section = role("list", { name: "System" });
        yield* page
          .expect(Locator.inside(section, link("Tools")))
          .toHaveAttribute("href", "/settings/tools");
        yield* page.expect(link("Tools")).toHaveAttribute("aria-current", "page");
        yield* eventually(
          page.expect(inCard(Locator.text("Not found. Nothing found at /opt/aria2c."))).toExist(),
        );
        expect(server.requests).toContain("GET /api/tools");
      }),
    ));

  test("a sign-in that ended while it was open makes it say the sign-in is gone", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => server.expireSession());
        const page = yield* HtmlPlay.make(ToolsPage, {});
        yield* eventually(
          Effect.sync(() => expect(page.root.emitted).toContainEqual(ToolsEvents.LostSession())),
        );
        expect(server.requests).toContain("GET /api/tools");
      }),
    ));
});
