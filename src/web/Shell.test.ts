import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { ServerSettings } from "../domain/Settings.ts";
import { homepage, version } from "../../package.json" with { type: "json" };
import { App, AppNoDeps } from "./App.ts";
import { AppRoute } from "./routes.ts";
import { PHONE } from "./shell/Panel.ts";
import { follow } from "./downloads/testing.ts";
import { NARROW, Shell, ShellEvents, ShellNoDeps } from "./Shell.ts";
import { DEFAULT_PREFS, type Prefs } from "./shell/Preferences.ts";
import { EVERY_STATE, eventually, type ServerSetup, testServer } from "./testing.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const link = (name: string | RegExp) => role("link", { name });
const sidebar = Locator.className("sidebar");

type Server = ReturnType<typeof testServer>;

/** The shell alone, on a route, with stored choices. */
const mountShell = (prefs: Prefs, route: AppRoute = AppRoute.Downloads()) =>
  HtmlPlay.make(Shell, { username: "owner", route, initialPrefs: prefs });

/** Runs `program` against the real app in memory, signed in. */
const run = <A, E>(
  setup: ServerSetup,
  program: (server: Server) => Effect.Effect<A, E, Layer.Success<Server["layer"]> | Scope.Scope>,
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

const mountApp = HtmlPlay.make(App, Router.props(AppRoute));

/** `Hoard v` and the version in `package.json`, as `/api/health` reports it. */
const VERSION = `Hoard v${version}`;

describe("Shell: the sidebar", () => {
  test("counts each view and marks the current one", () =>
    run({ jobs: EVERY_STATE, url: "/?view=unfinished" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        for (const name of ["All 5", "Finished 1", "Settings"]) {
          yield* eventually(page.expect(link(name)).toHaveAttribute("aria-current", false));
        }
        // Unfinished is every state but done, a failed job too.
        yield* page.expect(link("Unfinished 4")).toHaveAttribute("aria-current", "page");
        yield* page.expect(role("heading", { name: "Unfinished", level: 1 })).toExist();
        // Three views only: no view per state.
        for (const gone of [/^Downloading/, /^Paused/, /^Failed/, /^Cancelled/]) {
          yield* page.expect(Locator.inside(sidebar, link(gone))).toBeAbsent();
        }
      }),
    ));

  test("view links keep the sort", () =>
    run({ jobs: EVERY_STATE, url: "/?sort=name&dir=asc" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(
          page
            .expect(link("Finished 1"))
            .toHaveAttribute("href", "/?view=finished&sort=name&dir=asc"),
        );
        yield* page.expect(link("All 5")).toHaveAttribute("href", "/?sort=name&dir=asc");
      }),
    ));

  test("lists the categories that have downloads, each a list of its own", () =>
    run({ jobs: EVERY_STATE, url: "/?sort=name&dir=asc" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        const inSidebar = (name: string | RegExp) => Locator.inside(sidebar, link(name));
        yield* eventually(
          page
            .expect(inSidebar("Compressed 2"))
            .toHaveAttribute("href", "/?category=compressed&sort=name&dir=asc"),
        );
        yield* page.expect(inSidebar(/^Music/)).toBeAbsent();
        yield* follow("/?category=compressed");
        yield* eventually(page.expect(role("heading", { name: "Compressed", level: 1 })).toExist());
        yield* page.expect(inSidebar("Compressed 2")).toHaveAttribute("aria-current", "page");
        // The views are every category's, so none is current.
        yield* page.expect(inSidebar("All 5")).toHaveAttribute("aria-current", false);
        yield* page.expect(Locator.and(Locator.tag("tr"), Locator.attr("data-id"))).toHaveCount(2);
        // One without downloads shows while it is open.
        yield* follow("/?category=music");
        yield* eventually(page.expect(inSidebar("Music 0")).toExist());
        yield* page.expect(Locator.text("No downloads in this category.")).toExist();
      }),
    ));

  test("the keys page is in the shell, with New key as its main action", () =>
    run({ jobs: EVERY_STATE, url: "/keys" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(role("heading", { name: "API keys", level: 1 })).toExist());
        yield* eventually(page.expect(link("API keys 2")).toHaveAttribute("aria-current", "page"));
        yield* page
          .expect(Locator.inside(Locator.className("top-bar"), button("New key")))
          .toExist();
        yield* page.expect(Locator.text("Server up")).toExist();
        // The version the server runs, beside its state.
        yield* eventually(
          page.expect(Locator.inside(sidebar, Locator.attr("data-version"))).toHaveText(VERSION),
        );
      }),
    ));

  test("shows the total speed, what runs, and a line of the last minute", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        const card = Locator.className("speed-card");
        yield* eventually(page.expect(Locator.inside(card, Locator.text("8.0"))).toExist());
        yield* page.expect(Locator.inside(card, Locator.text("MiB/s"))).toExist();
        yield* page
          .expect(Locator.inside(card, Locator.text("1 downloading · 1 queued")))
          .toExist();
        yield* eventually(
          page
            .expect(role("img", { name: "Total speed over the last minute, peak 8.0 MiB/s" }))
            .toExist(),
        );
      }),
    ));
});

describe("Shell: the settings area and the speed limit", () => {
  test("has its own menu under a way back, each page with its own address", () =>
    run({ jobs: EVERY_STATE, url: "/settings/speed" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(
          page.expect(role("heading", { name: "Speed & queue", level: 1 })).toExist(),
        );
        for (const [section, name, href] of [
          ["General", "Speed & queue", "/settings/speed"],
          ["General", "Categories", "/settings/categories"],
          ["Access", "API keys 2", "/keys"],
          ["System", "Tools", "/settings/tools"],
          ["System", "Plugins", "/settings/plugins"],
          ["System", "Plugin market", "/settings/plugins/market"],
          ["System", "About", "/settings/about"],
        ] as const) {
          yield* eventually(
            page
              .expect(Locator.inside(role("list", { name: section }), link(name)))
              .toHaveAttribute("href", href),
          );
        }
        yield* page.expect(link("Speed & queue")).toHaveAttribute("aria-current", "page");
        yield* page
          .expect(Locator.inside(sidebar, link("Settings")))
          .toHaveAttribute("aria-current", "true");
        // The downloads' views step aside for it.
        yield* page.expect(link("All 5")).toBeAbsent();
        // The page holds the form, not the version.
        yield* page.expect(role("radio", { name: "Off" })).toExist();
        yield* page
          .expect(Locator.inside(Locator.tag("main"), Locator.attr("data-version")))
          .toBeAbsent();

        yield* page.expect(link("Back to downloads")).toHaveAttribute("href", "/");
        yield* follow(AppRoute.Downloads.href());
        yield* eventually(page.expect(link("All 5")).toHaveAttribute("aria-current", "page"));
        yield* page.expect(link("Back to downloads")).toBeAbsent();
        yield* page
          .expect(Locator.inside(sidebar, link("Settings")))
          .toHaveAttribute("href", "/settings/speed");
      }),
    ));

  test("/settings lists the pages, which is where the drawer's Settings goes", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(NARROW, true);
        const page = yield* mountApp;
        yield* eventually(page.expect(role("heading", { name: "All downloads" })).toExist());
        yield* page.click(button("Open navigation"));
        const drawer = role("dialog", { name: "Navigation" });
        const settings = Locator.inside(drawer, link("Settings"));
        yield* page.expect(settings).toHaveAttribute("href", "/settings");
        yield* page.click(settings);
        yield* follow(AppRoute.Settings.href());
        yield* eventually(page.expect(role("heading", { name: "Settings", level: 1 })).toExist());
        yield* page.expect(drawer).toBeAbsent();
        const main = Locator.tag("main");
        for (const [name, href] of [
          [/^Speed & queue /, "/settings/speed"],
          [/^API keys /, "/keys"],
          [/^Tools /, "/settings/tools"],
          [/^About /, "/settings/about"],
        ] as const) {
          yield* page.expect(Locator.inside(main, link(name))).toHaveAttribute("href", href);
        }
        // Each page leads back to the list.
        yield* follow(AppRoute.About.href());
        yield* eventually(page.expect(role("heading", { name: "About", level: 1 })).toExist());
        yield* page
          .expect(Locator.inside(main, link("Settings")))
          .toHaveAttribute("href", "/settings");
      }),
    ));

  test("the old speed limit address leads to Speed & queue", () =>
    run({ url: "/settings/speed-limit" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(
          page.expect(role("heading", { name: "Speed & queue", level: 1 })).toExist(),
        );
        yield* eventually(
          Effect.map(Router.props(AppRoute), ({ route }) => expect(route._tag).toBe("Speed")),
        );
        yield* page.expect(link("Speed & queue")).toHaveAttribute("aria-current", "page");
      }),
    ));

  test("the About page names the version the server runs", () =>
    run({ url: "/settings/about" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(role("heading", { name: "About", level: 1 })).toExist());
        yield* page.expect(link("About")).toHaveAttribute("aria-current", "page");
        yield* eventually(
          page
            .expect(Locator.inside(Locator.tag("main"), Locator.attr("data-version")))
            .toHaveText(VERSION),
        );
        yield* page
          .expect(link("Hoard on GitHub (opens in a new tab)"))
          .toHaveAttributes({ href: homepage, target: "_blank", rel: "noopener noreferrer" });
      }),
    ));

  test("a sign-in that ends on the About page, whose page asks nothing, returns to the sign-in form", () =>
    run({ jobs: EVERY_STATE, url: "/settings/about" }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(role("heading", { name: "About", level: 1 })).toExist());
        yield* Effect.promise(() => server.expireSession());
        // The shell's job poll, within a second and a half, gets a 401.
        yield* eventually(page.expect(role("heading", { name: "Sign in" })).toExist());
      }),
    ));

  test("a 401 from the shell's settings query on the About page says the sign-in is gone", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => server.expireSession());
        // The jobs and keys fail otherwise, so only the settings find the sign-in gone.
        server.state.fail.set("/api/jobs", 500);
        server.state.fail.set("/api/keys", 500);
        const page = yield* mountShell(
          { ...DEFAULT_PREFS, theme: "system", collapsed: false, folded: [] },
          AppRoute.About(),
        );
        yield* eventually(
          Effect.sync(() => expect(page.root.emitted).toContainEqual(ShellEvents.LostSession())),
        );
        expect(server.requests).toContain("GET /api/settings");
        server.state.fail.clear();
      }),
    ));

  test("the speed card's Limit shows the limit and sets a preset or Off at once", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        const card = Locator.className("speed-card");
        yield* eventually(page.expect(Locator.inside(card, button("Limit: Off"))).toExist());
        yield* page.click(button("Limit: Off"));
        yield* page
          .expect(role("menuitemradio", { name: "Off" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page.click(role("menuitemradio", { name: "1 MiB/s" }));
        yield* eventually(page.expect(button("Limit: 1 MiB/s")).toExist());
        expect(server.requests).toContain("PATCH /api/settings");

        yield* page.click(button("Limit: 1 MiB/s"));
        yield* page
          .expect(role("menuitemradio", { name: "1 MiB/s" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page.click(role("menuitemradio", { name: "Off" }));
        yield* eventually(page.expect(button("Limit: Off")).toExist());
      }),
    ));

  test("Custom… goes to the Speed & queue page", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(button("Limit: Off")).toExist());
        yield* page.click(button("Limit: Off"));
        yield* page.click(button("Custom…"));
        yield* eventually(
          page.expect(role("heading", { name: "Speed & queue", level: 1 })).toExist(),
        );
        const { route } = yield* Router.props(AppRoute);
        expect(route._tag).toBe("Speed");
      }),
    ));

  test("a limit the server refuses says so in the page", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        yield* eventually(page.expect(button("Limit: Off")).toExist());
        server.state.fail.set("/api/settings", 500);
        yield* page.click(button("Limit: Off"));
        yield* page.click(role("menuitemradio", { name: "5 MiB/s" }));
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText(
              "The speed limit was not changed. The server hit an unexpected error. Its log has the details.",
            ),
        );
        server.state.fail.clear();
      }),
    ));
});

describe("Shell: folding sections", () => {
  const downloads = button("Downloads");

  test("a heading folds its links and unfolds them, and the choice is kept", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell(DEFAULT_PREFS);
        yield* page.expect(downloads).toHaveAttribute("aria-expanded", "true");
        yield* page.expect(downloads).toHaveAttribute("aria-controls", /.+/);
        yield* eventually(page.expect(link("Finished 1")).toExist());

        yield* page.click(downloads);
        yield* page.expect(downloads).toHaveAttribute("aria-expanded", "false");
        yield* page.expect(link("Finished 1")).toBeAbsent();
        expect(server.state.prefs.at(-1)).toEqual({ ...DEFAULT_PREFS, folded: ["downloads"] });
        // Settings is outside the sections, so it always shows.
        yield* page.expect(link("Settings")).toExist();

        yield* page.click(downloads);
        yield* page.expect(link("Finished 1")).toExist();
        expect(server.state.prefs.at(-1)).toEqual(DEFAULT_PREFS);
      }),
    ));

  test("starts folded as stored, and a folded section still shows the current page", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        const page = yield* mountShell(
          { ...DEFAULT_PREFS, folded: ["downloads"] },
          AppRoute.Downloads({ search: { view: "finished", dir: "desc" } }),
        );
        yield* page.expect(downloads).toHaveAttribute("aria-expanded", "false");
        yield* eventually(page.expect(link("Finished 1")).toHaveAttribute("aria-current", "page"));
        yield* page.expect(link("All 5")).toBeAbsent();
        yield* page.expect(link("Unfinished 4")).toBeAbsent();
      }),
    ));

  test("the settings' headings are plain: nothing there folds", () =>
    run({}, () =>
      Effect.gen(function* () {
        const page = yield* mountShell(DEFAULT_PREFS, AppRoute.About());
        yield* page.expect(role("heading", { name: "System", level: 2 })).toExist();
        yield* page.expect(button("System")).toBeAbsent();
      }),
    ));

  test("the icon rail ignores folding: every link shows, and no heading button", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          collapsed: true,
          folded: ["downloads"],
        });
        yield* eventually(page.expect(link("Finished 1")).toExist());
        yield* page.expect(link("Settings")).toExist();
        yield* page.expect(downloads).toBeAbsent();
        yield* page.expect(role("heading", { name: "Downloads", level: 2 })).toExist();
      }),
    ));

  test("the drawer folds the same sections, and folding there is kept", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(NARROW, true);
        const page = yield* mountShell({ ...DEFAULT_PREFS, collapsed: true });
        const drawer = role("dialog", { name: "Navigation" });
        yield* page.click(button("Open navigation"));
        const inDrawer = <L extends Parameters<typeof Locator.inside>[1]>(target: L) =>
          Locator.inside(drawer, target);
        yield* page.click(inDrawer(downloads));
        yield* page.expect(inDrawer(downloads)).toHaveAttribute("aria-expanded", "false");
        yield* page.expect(inDrawer(link("Finished 1"))).toBeAbsent();
        // Folding doesn't close the drawer.
        yield* page.expect(drawer).toExist();
        expect(server.state.prefs.at(-1)?.folded).toEqual(["downloads"]);
      }),
    ));
});

describe("Shell: the speed card", () => {
  const card = Locator.className("speed-card");
  const shrink = button("Shrink the total speed");
  const fab = role("button", { name: "Total speed 8.0 MiB/s. Show details" });

  test("shrinks to a round button with the speed and opens again, and the choice is kept", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell(DEFAULT_PREFS);
        yield* page.click(shrink);
        yield* page.expect(card).toBeAbsent();
        yield* eventually(page.expect(fab).toHaveAttribute("aria-expanded", "false"));
        expect(server.state.prefs.at(-1)).toEqual({ ...DEFAULT_PREFS, speedOpen: false });
        yield* page.click(fab);
        yield* page.expect(card).toExist();
        expect(server.state.prefs.at(-1)).toEqual({ ...DEFAULT_PREFS, speedOpen: true });
      }),
    ));

  test("the stored choices win over the ones a history entry was left with, after a reload", () => {
    // The app and the shell keep nothing in history; the pages in them do.
    expect(AppNoDeps.definition.restore).toBe(false);
    expect(ShellNoDeps.definition.restore).toBe(false);
  });

  test("starts closed on a phone, unless it was opened there before", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(PHONE, true);
        const page = yield* mountShell(DEFAULT_PREFS);
        yield* eventually(page.expect(fab).toExist());
        yield* page.expect(card).toBeAbsent();
        const opened = yield* mountShell({ ...DEFAULT_PREFS, speedOpen: true });
        yield* eventually(opened.expect(card).toExist());
      }),
    ));

  test("hidden by the setting, the status bar shows the total speed", () =>
    run({ jobs: EVERY_STATE, url: "/settings/speed" }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(card).toExist());
        yield* page.change(role("checkbox", { name: "Show speed indicator" }), { checked: false });
        yield* page.expect(card).toBeAbsent();
        expect(server.state.prefs.at(-1)).toEqual({ ...DEFAULT_PREFS, showSpeed: false });
        yield* page.expect(link("Back to downloads")).toHaveAttribute("href", "/");
        yield* follow(AppRoute.Downloads.href());
        yield* eventually(
          page.expect(Locator.attr("data-total-speed")).toHaveText("Total: 8.0 MiB/s"),
        );
        yield* page.expect(card).toBeAbsent();
      }),
    ));
});

describe("Shell: collapsing", () => {
  test("collapses to a rail, and keeps the choice", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "dark",
          collapsed: false,
          folded: [],
        });
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", false);
        yield* page.click(button("Collapse sidebar"));
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", "");
        yield* page.expect(button("Expand sidebar")).toHaveAttribute("aria-expanded", "false");
        expect(server.state.prefs.at(-1)).toEqual({
          ...DEFAULT_PREFS,
          theme: "dark",
          collapsed: true,
          folded: [],
        });
        // The labels stay for screen readers, and the links keep their names.
        yield* eventually(page.expect(link("All 5")).toExist());
      }),
    ));

  test("starts collapsed when that was stored", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: true,
          folded: [],
        });
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", "");
        yield* page.click(button("Expand sidebar"));
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", false);
        expect(server.state.prefs.at(-1)).toEqual({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
      }),
    ));
});

describe("Shell: the theme", () => {
  test("is chosen from a menu, applied and kept", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        const dark = role("menuitemradio", { name: "Dark" });
        yield* page.expect(dark).toBeAbsent();
        yield* page.click(button("Theme: System"));
        yield* page
          .expect(role("menuitemradio", { name: "System" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page.click(dark);
        yield* page.expect(dark).toBeAbsent();
        expect(server.state.prefs.at(-1)).toEqual({
          ...DEFAULT_PREFS,
          theme: "dark",
          collapsed: false,
          folded: [],
        });
        yield* page.click(button("Theme: Dark"));
        yield* page.expect(dark).toHaveAttribute("aria-checked", "true");
      }),
    ));
});

describe("Shell: the narrow screen's drawer", () => {
  test("opens from the top bar, and closes by its button or as the window widens", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(NARROW, true);
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: true,
          folded: [],
        });
        const drawer = role("dialog", { name: "Navigation" });
        yield* page.expect(drawer).toBeAbsent();

        yield* page.click(button("Open navigation"));
        yield* page.expect(drawer).toExist();
        // Never a rail in the drawer: the labels show.
        yield* eventually(page.expect(Locator.inside(drawer, link("Unfinished 4"))).toExist());
        yield* page.click(button("Close navigation"));
        yield* page.expect(drawer).toBeAbsent();

        yield* page.click(button("Open navigation"));
        yield* page.expect(drawer).toExist();
        yield* TestMediaQueries.set(NARROW, false);
        yield* TestHost.settle;
        yield* page.expect(drawer).toBeAbsent();
      }),
    ));

  test("a sign-out that fails from the drawer closes it, and says why in the page", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(NARROW, true);
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        const drawer = role("dialog", { name: "Navigation" });
        yield* page.click(button("Open navigation"));
        yield* page.click(Locator.inside(drawer, button("owner")));
        server.state.offline = true;
        yield* page.click(Locator.inside(drawer, button("Sign out")));
        yield* page.expect(drawer).toBeAbsent();
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText("Can't reach the Hoard server. Check that it is running, then try again."),
        );
        server.state.offline = false;
      }),
    ));

  test("the drawer's brand link closes the drawer as it goes", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(NARROW, true);
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        const drawer = role("dialog", { name: "Navigation" });
        yield* page.click(button("Open navigation"));
        yield* page.click(Locator.inside(drawer, link("Hoard, all downloads")));
        yield* page.expect(drawer).toBeAbsent();
      }),
    ));

  test("signs out from the account menu", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({
          ...DEFAULT_PREFS,
          theme: "system",
          collapsed: false,
          folded: [],
        });
        yield* page.expect(Locator.inside(sidebar, button("Sign out"))).toBeAbsent();
        yield* page.click(button("owner"));
        yield* page.click(button("Sign out"));
        yield* eventually(Effect.sync(() => expect(server.requests).toContain("POST /api/logout")));
      }),
    ));
});

describe("Shell: saves of the settings", () => {
  const atOnce = role("combobox", { name: "Downloads at once" });
  /** The settings the server holds now, read as another tab would. */
  const stored = (server: Server) =>
    Effect.promise(async () => {
      const response = await server.app.handle(
        new Request("http://hoard.test/api/settings", {
          headers: { cookie: server.state.cookie ?? "" },
        }),
      );
      return (await response.json()) as ServerSettings;
    });

  test("choices made just before leaving the page are saved, the last one last", () =>
    run({ jobs: EVERY_STATE, url: "/settings/speed" }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(atOnce).toHaveValue("3"));
        server.state.slow.set("/api/settings", 200);
        yield* page.change(atOnce, "5");
        yield* page.change(atOnce, "7");
        yield* follow("/keys");
        yield* page.expect(atOnce).toBeAbsent();
        yield* eventually(
          Effect.map(stored(server), (settings) => expect(settings.simultaneousDownloads).toBe(7)),
        );
      }),
    ));

  test("a limit set from the speed card after a slow save of the form is the one that stays", () =>
    run({ jobs: EVERY_STATE, url: "/settings/speed" }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(atOnce).toHaveValue("3"));
        yield* page.type(role("textbox", { name: "Speed" }), "7");
        yield* eventually(page.expect(button("Limit: Off")).toExist());
        server.state.slow.set("/api/settings", 300);
        yield* page.submit(Locator.tag("form"));
        // Were it sent at once, it would arrive before the form's.
        server.state.slow.clear();
        yield* page.click(button("Limit: Off"));
        yield* page.click(role("menuitemradio", { name: "1 MiB/s" }));
        const patches = () => server.requests.filter((one) => one === "PATCH /api/settings").length;
        yield* eventually(Effect.sync(() => expect(patches()).toBe(2)));
        yield* eventually(
          Effect.map(stored(server), (settings) =>
            expect(settings.downloadSpeedLimit).toBe(1024 ** 2),
          ),
        );
        yield* eventually(page.expect(button("Limit: 1 MiB/s")).toExist());
      }),
    ));

  test("Apply waits for a limit still being saved from the speed card", () =>
    run({ jobs: EVERY_STATE, url: "/settings/speed" }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(button("Limit: Off")).toExist());
        server.state.slow.set("/api/settings", 300);
        yield* page.click(button("Limit: Off"));
        yield* page.click(role("menuitemradio", { name: "1 MiB/s" }));
        yield* page.click(button("Apply to running downloads now"));
        yield* eventually(
          Effect.sync(() => expect(server.requests).toContain("POST /api/settings/apply")),
        );
        expect(server.requests).toContain("PATCH /api/settings");
        expect(server.requests.indexOf("PATCH /api/settings")).toBeLessThan(
          server.requests.indexOf("POST /api/settings/apply"),
        );
      }),
    ));
});
