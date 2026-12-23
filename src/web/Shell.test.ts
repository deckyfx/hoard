import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";
import { NARROW, Shell } from "./Shell.ts";
import type { Prefs } from "./shell/Preferences.ts";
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

describe("Shell: the sidebar", () => {
  test("counts each view and marks the current one", () =>
    run({ jobs: EVERY_STATE, url: "/?view=paused" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        for (const name of [
          "All 6",
          "Unfinished 3",
          "Downloading 1",
          "Queued 1",
          "Finished 1",
          "Failed 1",
          "Cancelled 1",
          "API keys 2",
        ]) {
          yield* eventually(page.expect(link(name)).toHaveAttribute("aria-current", false));
        }
        yield* page.expect(link("Paused 1")).toHaveAttribute("aria-current", "page");
        yield* page.expect(role("heading", { name: "Paused", level: 1 })).toExist();
      }),
    ));

  test("view links keep the sort", () =>
    run({ jobs: EVERY_STATE, url: "/?sort=name&dir=asc" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(
          page.expect(link("Failed 1")).toHaveAttribute("href", "/?view=failed&sort=name&dir=asc"),
        );
        yield* page.expect(link("All 6")).toHaveAttribute("href", "/?sort=name&dir=asc");
      }),
    ));

  test("the keys page is in the shell, with New key as its main action", () =>
    run({ jobs: EVERY_STATE, url: "/keys" }, () =>
      Effect.gen(function* () {
        const page = yield* mountApp;
        yield* eventually(page.expect(role("heading", { name: "API keys", level: 1 })).toExist());
        yield* eventually(page.expect(link("API keys 2")).toHaveAttribute("aria-current", "page"));
        yield* page.expect(link("All 6")).toHaveAttribute("aria-current", false);
        yield* page
          .expect(Locator.inside(Locator.className("top-bar"), button("New key")))
          .toExist();
        yield* page.expect(Locator.text("Server up")).toExist();
      }),
    ));

  test("shows the total speed, what runs, and a line of the last minute", () =>
    run({ jobs: EVERY_STATE }, () =>
      Effect.gen(function* () {
        const page = yield* mountShell({ theme: "system", collapsed: false });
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

describe("Shell: collapsing", () => {
  test("collapses to a rail, and keeps the choice", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({ theme: "dark", collapsed: false });
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", false);
        yield* page.click(button("Collapse sidebar"));
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", "");
        yield* page.expect(button("Expand sidebar")).toHaveAttribute("aria-expanded", "false");
        expect(server.state.prefs.at(-1)).toEqual({ theme: "dark", collapsed: true });
        // The labels stay for screen readers, and the links keep their names.
        yield* eventually(page.expect(link("All 6")).toExist());
      }),
    ));

  test("starts collapsed when that was stored", () =>
    run({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({ theme: "system", collapsed: true });
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", "");
        yield* page.click(button("Expand sidebar"));
        yield* page.expect(Locator.className("shell")).toHaveAttribute("data-collapsed", false);
        expect(server.state.prefs.at(-1)).toEqual({ theme: "system", collapsed: false });
      }),
    ));
});

describe("Shell: the theme", () => {
  test("is chosen from a menu, applied and kept", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({ theme: "system", collapsed: false });
        const dark = role("menuitemradio", { name: "Dark" });
        yield* page.expect(dark).toBeAbsent();
        yield* page.click(button("Theme: System"));
        yield* page
          .expect(role("menuitemradio", { name: "System" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page.click(dark);
        yield* page.expect(dark).toBeAbsent();
        expect(server.state.prefs.at(-1)).toEqual({ theme: "dark", collapsed: false });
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
        const page = yield* mountShell({ theme: "system", collapsed: true });
        const drawer = role("dialog", { name: "Navigation" });
        yield* page.expect(drawer).toBeAbsent();

        yield* page.click(button("Open navigation"));
        yield* page.expect(drawer).toExist();
        // Never a rail in the drawer: the labels show.
        yield* eventually(page.expect(Locator.inside(drawer, link("Paused 1"))).toExist());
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
        const page = yield* mountShell({ theme: "system", collapsed: false });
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
        const page = yield* mountShell({ theme: "system", collapsed: false });
        const drawer = role("dialog", { name: "Navigation" });
        yield* page.click(button("Open navigation"));
        yield* page.click(Locator.inside(drawer, link("Hoard, all downloads")));
        yield* page.expect(drawer).toBeAbsent();
      }),
    ));

  test("signs out from the account menu", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* mountShell({ theme: "system", collapsed: false });
        yield* page.expect(Locator.inside(sidebar, button("Sign out"))).toBeAbsent();
        yield* page.click(button("owner"));
        yield* page.click(button("Sign out"));
        yield* eventually(Effect.sync(() => expect(server.requests).toContain("POST /api/logout")));
      }),
    ));
});
