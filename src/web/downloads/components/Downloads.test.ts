import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { App } from "../../App.ts";
import { AppRoute } from "../../routes.ts";
import { PHONE } from "../../shell/Panel.ts";
import { EVERY_STATE, eventually, job, type ServerSetup, testServer } from "../../testing.ts";
import { type DownloadsView, sourceLabel } from "../list.ts";
import { Downloads, DownloadsNoDeps, restoreDownloads, withResult } from "./Downloads.ts";
import { AddValidation, type Model, Notice } from "./model.ts";

const role = HtmlLocator.role;
const row = (name: string) => role("row", { name });
const inRow = (name: string, locator: Locator.Locator) => Locator.inside(row(name), locator);
const button = (name: string) => role("button", { name });
const address = role("textbox", { name: "Address" });
const fileName = role("textbox", { name: "File name (optional)" });
const tags = role("textbox", { name: "Tags (optional)" });
const search = role("searchbox", { name: "Search downloads" });
const addDialog = role("dialog", { name: "Add a download" });
const toolbar = role("toolbar", { name: "Selected downloads" });
const inToolbar = (name: string | RegExp) => Locator.inside(toolbar, role("button", { name }));
/** The rows of jobs, not the head. */
const jobRows = Locator.and(Locator.tag("tr"), Locator.attr("data-id"));
const more = (name: string) => button(`More actions for ${name}`);
const menuItem = (name: string, item: string) => inRow(name, button(item));
const tick = (name: string) => role("checkbox", { name: `Select ${name}` });
const tickAll = role("checkbox", { name: "Select all shown downloads" });

type Server = ReturnType<typeof testServer>;

/** Mounts the page on a view, as the shell does. */
const mountAt = (view: DownloadsView = "all") =>
  HtmlPlay.make(Downloads, {
    route: AppRoute.Downloads({ search: { view, sort: "added", dir: "desc" } }),
  });

/** Runs `program` with the downloads page over the real app in memory, signed in. */
const play = <E>(
  setup: ServerSetup & {
    readonly view?: DownloadsView;
    /** A phone-sized window. */
    readonly phone?: boolean;
    readonly prepare?: (server: Server) => Promise<void>;
  },
  program: (
    server: Server,
    page: Effect.Success<ReturnType<typeof mountAt>>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.prepare) yield* Effect.promise(() => setup.prepare!(server));
      if (setup.phone) yield* TestMediaQueries.set(PHONE, true);
      const page = yield* mountAt(setup.view);
      yield* eventually(page.expect(role("heading", { level: 1 })).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The whole signed-in dashboard, for what goes through the address. */
const mountApp = HtmlPlay.make(App, Router.props(AppRoute));

const playApp = <E>(
  setup: ServerSetup & { readonly phone?: boolean },
  program: (
    server: Server,
    page: Effect.Success<typeof mountApp>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.phone) yield* TestMediaQueries.set(PHONE, true);
      const page = yield* mountApp;
      yield* eventually(page.expect(jobRows).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The current route, as the address says. */
const currentRoute = Effect.map(Router.props(AppRoute), ({ route }) => route);

/** Ids of the shown rows, top to bottom. */
const order = (page: { readonly root: { readonly container: TestHost.TestNode } }) =>
  Locator.all(page.root.container, jobRows).map((node) =>
    node._tag === "Text" ? "" : (node.attrs["data-id"] ?? ""),
  );

/** How often the jobs were listed. */
const listings = (server: Server) =>
  server.requests.filter((request) => request === "GET /api/jobs").length;

describe("Downloads: the table", () => {
  test("shows every job with its state, newest first", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        expect(order(page)).toEqual(EVERY_STATE.map((one) => one.id));
        for (const [name, state] of [
          ["ubuntu.iso", "Downloading"],
          ["queued.zip", "Queued"],
          ["paused.mkv", "Paused"],
          ["done.pdf", "Done"],
          ["failed.bin", "Failed"],
          ["cancelled.tar", "Cancelled"],
        ] as const) {
          yield* page.expect(inRow(name, Locator.text(state))).toExist();
        }
        yield* page.expect(inRow("failed.bin", Locator.text("The server answered 404"))).toExist();
        yield* page.expect(role("heading", { name: "All downloads" })).toExist();
      }),
    ));

  test("shows size, progress, speed and time left of a running job", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page
            .expect(role("progressbar", { name: "Progress of ubuntu.iso" }))
            .toHaveAttribute("value", "25"),
        );
        yield* page.expect(inRow("ubuntu.iso", Locator.text("25%"))).toExist();
        yield* page.expect(inRow("ubuntu.iso", Locator.text("1.0 GiB of 4.0 GiB"))).toExist();
        yield* page.expect(inRow("ubuntu.iso", Locator.text("4.0 GiB"))).toExist();
        yield* page.expect(inRow("ubuntu.iso", Locator.text("8.0 MiB/s"))).toExist();
        yield* page.expect(inRow("ubuntu.iso", Locator.text("6m 24s"))).toExist();
        // Speed and time left only while moving.
        yield* page.expect(inRow("queued.zip", Locator.text("8.0 MiB/s"))).toBeAbsent();
        yield* page
          .expect(role("progressbar", { name: "Progress of done.pdf" }))
          .toHaveAttribute("value", "100");
      }),
    ));

  test("sweeps the bar of a running download of unknown size", () =>
    play(
      { jobs: [job({ id: "stream", fileName: "live.ts", state: "downloading", doneBytes: 2048 })] },
      (_, page) =>
        Effect.gen(function* () {
          const bar = role("progressbar", { name: "Progress of live.ts" });
          yield* eventually(page.expect(bar).toExist());
          yield* page.expect(bar).toHaveAttribute("value", false);
          yield* page.expect(inRow("live.ts", Locator.text("Unknown size"))).toExist();
        }),
    ));

  test("tiles each file by its kind", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(inRow("done.pdf", role("img", { name: "Document" }))).toExist(),
        );
        yield* page.expect(inRow("paused.mkv", role("img", { name: "Video" }))).toExist();
        yield* page.expect(inRow("queued.zip", role("img", { name: "Archive" }))).toExist();
        yield* page.expect(inRow("ubuntu.iso", role("img", { name: "Disc image" }))).toExist();
      }),
    ));

  test("says which key added a job, and its tags", () =>
    play(
      {
        jobs: [
          ...EVERY_STATE,
          job({ id: "tagged", fileName: "tagged.mp3", tags: ["music", "live"] }),
        ],
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(
            page.expect(inRow("ubuntu.iso", Locator.text("from laptop"))).toExist(),
          );
          yield* page.expect(inRow("ubuntu.iso", Locator.text("files.example.com"))).toExist();
          yield* page.expect(inRow("paused.mkv", Locator.text("from desktop"))).toExist();
          yield* page.expect(inRow("done.pdf", Locator.text("from dashboard"))).toExist();
          yield* page.expect(inRow("tagged.mp3", Locator.text("music"))).toExist();
          yield* page.expect(inRow("tagged.mp3", Locator.text("live"))).toExist();
        }),
    ));

  test("marks jobs whose key is revoked", () =>
    play({ jobs: EVERY_STATE, prepare: (server) => server.revoke("desktop") }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(inRow("paused.mkv", Locator.text("from desktop (revoked)"))).toExist(),
        );
        yield* page.expect(inRow("ubuntu.iso", Locator.text("from laptop"))).toExist();
      }),
    ));

  test("sums up the view under its title", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(Locator.text("6 items · 4.0 GiB total · 1 downloading")).toExist(),
        );
        yield* page.expect(Locator.text("1 downloading · 1 queued · 1 paused")).toExist();
        yield* page.expect(Locator.text("Updated ", { exact: false })).toExist();
      }),
    ));
});

describe("Downloads: views", () => {
  for (const [view, title, ids] of [
    ["unfinished", "Unfinished", ["downloading", "queued", "paused"]],
    ["downloading", "Downloading", ["downloading"]],
    ["queued", "Queued", ["queued"]],
    ["paused", "Paused", ["paused"]],
    ["finished", "Finished", ["done"]],
    ["failed", "Failed", ["failed"]],
    ["cancelled", "Cancelled", ["cancelled"]],
  ] as const) {
    test(`${view} shows only its jobs`, () =>
      play({ jobs: EVERY_STATE, view }, (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(ids.length));
          expect(order(page)).toEqual([...ids]);
          yield* page.expect(role("heading", { name: title, level: 1 })).toExist();
        }),
      ));
  }

  test("an empty view says so, with Add URL", () =>
    play(
      { jobs: [job({ id: "a", fileName: "a.zip", state: "done" })], view: "failed" },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(Locator.text("Nothing has failed.")).toExist());
          yield* page
            .expect(Locator.inside(Locator.className("empty-state"), button("Add URL")))
            .toExist();
        }),
    ));

  test("is empty, with a hint, before the first download", () =>
    play({}, (_, page) => eventually(page.expect(Locator.text("No downloads yet.")).toExist())));

  test("shows grey rows, hidden from screen readers, while the first list loads", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        // A Scene runs no query: the list stays as it is before its first answer.
        const scene = yield* HtmlScene.make(DownloadsNoDeps, { route: AppRoute.Downloads() });
        scene
          .expect(Locator.className("skeleton"))
          .toHaveAttribute("aria-hidden", "true")
          .expect(Locator.className("skeleton"))
          .toHaveAttribute("inert", "")
          .expect(role("status"))
          .toHaveText("Loading downloads…")
          .expect(role("table"))
          .toBeAbsent()
          .keepPending("jobs")
          .keepPending("keys");
      }).pipe(Effect.scoped),
    ));
});

describe("Downloads: row actions", () => {
  test("offer only what each state allows", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(button("Pause ubuntu.iso")).toExist());
        yield* page.expect(button("Pause queued.zip")).toExist();
        yield* page.expect(button("Resume paused.mkv")).toExist();
        yield* page.expect(button("Pause paused.mkv")).toBeAbsent();
        for (const name of ["done.pdf", "failed.bin", "cancelled.tar"]) {
          yield* page
            .expect(inRow(name, role("button", { name: /^(Pause|Resume) / })))
            .toBeAbsent();
          yield* page.click(more(name));
          yield* page.expect(menuItem(name, "Copy link")).toExist();
          for (const item of ["Pause", "Resume", "Cancel"]) {
            yield* page.expect(menuItem(name, item)).toBeAbsent();
          }
          yield* page.click(more(name));
        }
        yield* page.click(more("paused.mkv"));
        yield* page.expect(menuItem("paused.mkv", "Resume")).toExist();
        yield* page.expect(menuItem("paused.mkv", "Pause")).toBeAbsent();
        yield* page.expect(menuItem("paused.mkv", "Cancel")).toExist();
      }),
    ));

  test("the menu opens on its button, closed elsewhere, and says so", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(more("queued.zip")).toExist());
        yield* page.expect(menuItem("queued.zip", "Copy link")).toBeAbsent();
        yield* page.expect(more("queued.zip")).toHaveAttribute("aria-expanded", "false");
        yield* page.click(more("queued.zip"));
        yield* page.expect(more("queued.zip")).toHaveAttribute("aria-expanded", "true");
        yield* page.expect(menuItem("queued.zip", "Copy link")).toExist();
        yield* page.expect(menuItem("ubuntu.iso", "Copy link")).toBeAbsent();
      }),
    ));

  test("pause and resume a job", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(button("Pause ubuntu.iso")).toExist());
        yield* page.click(button("Pause ubuntu.iso"));
        yield* eventually(page.expect(button("Resume ubuntu.iso")).toExist());
        yield* page.expect(inRow("ubuntu.iso", Locator.text("Paused"))).toExist();
        yield* page.click(more("ubuntu.iso"));
        yield* page.click(menuItem("ubuntu.iso", "Resume"));
        yield* eventually(page.expect(inRow("ubuntu.iso", Locator.text("Queued"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/downloading/pause");
        expect(server.requests).toContain("POST /api/jobs/downloading/resume");
      }),
    ));

  test("cancel asks first in a dialog, and Keep changes nothing", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "Cancel this download?" });
        yield* eventually(page.expect(more("queued.zip")).toExist());
        yield* page.click(more("queued.zip"));
        yield* page.click(menuItem("queued.zip", "Cancel"));
        yield* page.expect(dialog).toExist();
        yield* page.expect(Locator.inside(dialog, Locator.text("queued.zip stops"))).toExist();
        yield* page.click(button("Keep downloading"));
        yield* page.expect(dialog).toBeAbsent();
        expect(server.requests).not.toContain("POST /api/jobs/queued/cancel");

        yield* page.click(more("queued.zip"));
        yield* page.click(menuItem("queued.zip", "Cancel"));
        yield* page.click(button("Cancel download"));
        yield* eventually(page.expect(inRow("queued.zip", Locator.text("Cancelled"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/queued/cancel");
      }),
    ));

  test("copies a job's link, and says so", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(more("done.pdf")).toExist());
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Copy link"));
        yield* eventually(page.expect(Locator.text("Copied the link of done.pdf.")).toExist());
        expect(server.state.copied).toEqual(["https://files.example.com/done.iso"]);
        yield* page.expect(menuItem("done.pdf", "Copy link")).toBeAbsent();
      }),
    ));
});

describe("Downloads: selection and bulk actions", () => {
  test("the head box selects every shown row, and shows a partial choice", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.expect(tickAll).toBeChecked(false);
        yield* page.expect(tickAll).toHaveAttribute("data-mixed", false);

        yield* page.click(tick("queued.zip"));
        yield* page.expect(tickAll).toBeChecked(false);
        yield* page.expect(tickAll).toHaveAttribute("data-mixed", "");
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-selected", "");
        yield* page.expect(Locator.text("1 selected")).toExist();
        // A wide window keeps its toolbar and status bar; the selection bar is a phone's.
        yield* page.expect(Locator.className("selection-bar")).toBeAbsent();

        yield* page.click(tickAll);
        yield* page.expect(tickAll).toBeChecked(true);
        yield* page.expect(tickAll).toHaveAttribute("data-mixed", false);
        yield* page.expect(Locator.text("6 selected")).toExist();

        yield* page.click(tickAll);
        yield* page.expect(tickAll).toBeChecked(false);
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-selected", false);
        yield* page.expect(Locator.text(" selected", { exact: false })).toBeAbsent();
      }),
    ));

  test("each bulk action counts and acts on only the ticked jobs that allow it", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        // Nothing ticked: all three wait, focusable, as aria-disabled.
        for (const name of [
          "Resume selected downloads",
          "Pause selected downloads",
          "Cancel selected downloads",
        ]) {
          yield* page.expect(inToolbar(name)).toHaveAttribute("aria-disabled", "true");
        }
        for (const name of ["ubuntu.iso", "paused.mkv", "done.pdf"]) yield* page.click(tick(name));
        yield* page.expect(inToolbar("Resume 1 download")).toHaveAttribute("aria-disabled", false);
        yield* page.expect(inToolbar("Pause 1 download")).toHaveAttribute("aria-disabled", false);
        yield* page.expect(inToolbar("Cancel 2 downloads")).toHaveAttribute("aria-disabled", false);

        yield* page.click(inToolbar("Pause 1 download"));
        yield* eventually(page.expect(inRow("ubuntu.iso", Locator.text("Paused"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/downloading/pause");
        expect(server.requests).not.toContain("POST /api/jobs/paused/pause");
        expect(server.requests).not.toContain("POST /api/jobs/done/pause");

        // Both ticked jobs are paused now: Resume takes both.
        yield* eventually(page.expect(inToolbar("Resume 2 downloads")).toExist());
        yield* page.click(inToolbar("Resume 2 downloads"));
        yield* eventually(page.expect(inRow("paused.mkv", Locator.text("Queued"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/paused/resume");
      }),
    ));

  test("bulk cancel asks first, naming how many", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.click(tickAll);
        const dialog = role("dialog", { name: "Cancel 3 downloads?" });
        yield* page.click(inToolbar("Cancel 3 downloads"));
        yield* page.expect(dialog).toExist();
        for (const name of ["ubuntu.iso", "queued.zip", "paused.mkv"]) {
          yield* page.expect(Locator.inside(dialog, Locator.text(name))).toExist();
        }
        yield* page.click(button("Keep downloading"));
        expect(server.requests.filter((r) => r.endsWith("/cancel"))).toEqual([]);

        yield* page.click(inToolbar("Cancel 3 downloads"));
        yield* page.click(button("Cancel downloads"));
        yield* eventually(page.expect(inRow("paused.mkv", Locator.text("Cancelled"))).toExist());
        expect(server.requests.filter((r) => r.endsWith("/cancel")).toSorted()).toEqual([
          "POST /api/jobs/downloading/cancel",
          "POST /api/jobs/paused/cancel",
          "POST /api/jobs/queued/cancel",
        ]);
      }),
    ));

  test("a ticked row out of view is left alone", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.type(search, "queued");
        yield* page.expect(jobRows).toHaveCount(1);
        yield* page.click(inToolbar("Pause 1 download"));
        yield* eventually(page.expect(inRow("queued.zip", Locator.text("Paused"))).toExist());
        expect(server.requests).not.toContain("POST /api/jobs/downloading/pause");
      }),
    ));
});

describe("Downloads: sorting", () => {
  test("a column head sorts, turns around, says so with aria-sort, and keeps it in the address", () =>
    playApp({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        const head = (name: string) => role("columnheader", { name });
        yield* page.expect(head("Added")).toHaveAttribute("aria-sort", "descending");
        yield* page.expect(head("Name")).toHaveAttribute("aria-sort", false);

        yield* page.click(button("Name"));
        yield* eventually(page.expect(head("Name")).toHaveAttribute("aria-sort", "ascending"));
        yield* page.expect(head("Added")).toHaveAttribute("aria-sort", false);
        expect(order(page)).toEqual([
          "cancelled",
          "done",
          "failed",
          "paused",
          "queued",
          "downloading",
        ]);
        const byName = yield* currentRoute;
        expect(byName._tag === "Downloads" && byName.search).toEqual({
          view: "all",
          sort: "name",
          dir: "asc",
        });
        yield* page.expect(Locator.text("Sorted by name, ascending.")).toExist();

        yield* page.click(button("Name"));
        yield* eventually(page.expect(head("Name")).toHaveAttribute("aria-sort", "descending"));
        expect(order(page)).toEqual([
          "downloading",
          "queued",
          "paused",
          "failed",
          "done",
          "cancelled",
        ]);

        yield* page.click(button("Size"));
        yield* eventually(page.expect(head("Size")).toHaveAttribute("aria-sort", "descending"));
        expect(order(page).slice(0, 3)).toEqual(["downloading", "done", "paused"]);
        const bySize = yield* currentRoute;
        expect(bySize._tag === "Downloads" && bySize.search.sort).toBe("size");
      }),
    ));

  test("the sort in the address is the sort shown", () =>
    playApp({ jobs: EVERY_STATE, url: "/?sort=status&dir=asc" }, (_, page) =>
      Effect.gen(function* () {
        yield* page
          .expect(role("columnheader", { name: "Status" }))
          .toHaveAttribute("aria-sort", "ascending");
        expect(order(page)).toEqual([
          "downloading",
          "queued",
          "paused",
          "failed",
          "done",
          "cancelled",
        ]);
      }),
    ));
});

describe("Downloads: search", () => {
  test("filters as you type, by name, host, tag and creator", () =>
    play(
      {
        jobs: [
          ...EVERY_STATE,
          job({
            id: "tagged",
            url: "https://cdn.example.org/a/b.mp3",
            fileName: "song.mp3",
            tags: ["music"],
          }),
        ],
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(7));
          yield* page.type(search, "UBUNTU");
          yield* page.expect(jobRows).toHaveCount(1);
          yield* page.expect(row("ubuntu.iso")).toExist();
          yield* page.type(search, "cdn.example.org");
          yield* page.expect(row("song.mp3")).toExist();
          yield* page.type(search, "music");
          yield* page.expect(jobRows).toHaveCount(1);
          yield* page.type(search, "laptop");
          yield* page.expect(jobRows).toHaveCount(2);
          yield* page
            .expect(Locator.text("2 items · 4.0 GiB total · 1 downloading matching “laptop”"))
            .toExist();
        }),
    ));

  test("says when nothing matches, and clears", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.type(search, "nothing like this");
        yield* page.expect(Locator.text("No downloads match “nothing like this”.")).toExist();
        yield* page.click(button("Clear search"));
        yield* page.expect(search).toHaveValue("");
        yield* page.expect(jobRows).toHaveCount(6);
        yield* page.expect(search).toBeFocused();
      }),
    ));

  test("/ and Ctrl+K go to the search field", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.press("/");
        yield* page.expect(search).toBeFocused();
        yield* page.blur(search);
        yield* page.press("k", { ctrl: true });
        yield* page.expect(search).toBeFocused();
      }),
    ));
});

describe("Downloads: adding a link", () => {
  test("Add URL opens the dialog; it adds, closes, and lights up the new row", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.click(button("Add URL"));
        yield* page.expect(addDialog).toExist();
        yield* page.type(address, "https://example.com/files/big.iso");
        yield* page.type(fileName, "renamed.iso");
        yield* page.type(tags, " linux, iso ,linux,");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        yield* eventually(page.expect(row("renamed.iso")).toExist());
        yield* page.expect(row("renamed.iso")).toHaveAttribute("data-new", "");
        yield* page.expect(inRow("renamed.iso", Locator.text("from dashboard"))).toExist();
        yield* page.expect(inRow("renamed.iso", Locator.text("linux"))).toExist();
        yield* page.expect(inRow("renamed.iso", Locator.text("iso"))).toExist();
        yield* page.expect(Locator.text("Added renamed.iso.")).toExist();
        expect(server.requests).toContain("POST /api/jobs");
        // Opened again, it starts blank.
        yield* page.click(button("Add URL"));
        yield* page.expect(address).toHaveValue("");
      }),
    ));

  test("a refused address is explained inside the dialog", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(Locator.inside(Locator.className("top-bar"), button("Add URL")));
        yield* page.type(address, "http://127.0.0.1/secret.txt");
        yield* page.click(button("Add download"));
        yield* eventually(
          page
            .expect(Locator.inside(addDialog, role("status")))
            .toHaveText(
              "127.0.0.1 is a private or local address. Hoard only downloads from the public internet, unless the server's ALLOWED_HOSTS lists the host.",
            ),
        );
        yield* page.expect(addDialog).toExist();
      }),
    ));

  test("an address that is not http or https is caught before sending", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(Locator.inside(Locator.className("top-bar"), button("Add URL")));
        yield* page.type(address, "ftp://example.com/file");
        yield* page.click(button("Add download"));
        yield* page
          .expect(
            Locator.text("Start with https:// or http://, such as https://example.com/file.iso"),
          )
          .toExist();
        expect(server.requests).not.toContain("POST /api/jobs");
      }),
    ));

  test("n opens the dialog, but not while typing in a field", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.focus(search);
        yield* page.press("n", { editable: true });
        yield* page.expectIgnored();
        yield* page.expect(addDialog).toBeAbsent();
        yield* page.blur(search);
        yield* page.press("n");
        yield* page.expect(addDialog).toExist();
        yield* page.click(button("Cancel"));
        yield* page.expect(addDialog).toBeAbsent();
      }),
    ));

  test("from a view that wouldn't show it, moves to All", () =>
    playApp({ jobs: EVERY_STATE, url: "/?view=failed" }, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(Locator.inside(Locator.className("top-bar"), button("Add URL")));
        yield* page.type(address, "https://example.com/new.zip");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(row("new.zip")).toExist());
        const route = yield* currentRoute;
        expect(route._tag === "Downloads" && route.search.view).toBe("all");
        yield* page.expect(role("heading", { name: "All downloads", level: 1 })).toExist();
      }),
    ));
});

describe("Downloads: on a phone", () => {
  const selectionBar = Locator.className("selection-bar");
  const fab = Locator.and(Locator.className("fab"), role("button", { name: "Add URL" }));
  const status = Locator.text("1 downloading · 1 queued · 1 paused");

  test("Add floats at the bottom; the top bar holds search, Select and Refresh", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.expect(fab).toExist();
        yield* page.expect(button("Add URL")).toHaveCount(1);
        const topBar = Locator.className("top-bar");
        for (const name of ["Search downloads", "Select", "Refresh the list"]) {
          yield* page.expect(Locator.inside(topBar, button(name))).toExist();
        }
        yield* page.expect(toolbar).toBeAbsent();
        yield* page.click(fab);
        yield* page.expect(addDialog).toExist();
        // Under a dialog the button steps aside (not only out of reach behind the inert page).
        yield* page.expect(Locator.className("fab")).toBeAbsent();
      }),
    ));

  test("cards have no tick boxes until Select; then the bar, and out again", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.expect(tick("ubuntu.iso")).toBeAbsent();
        yield* page.expect(selectionBar).toBeAbsent();
        yield* page.expect(status).toExist();

        yield* page.click(button("Select"));
        yield* page.expect(button("Select")).toHaveAttribute("aria-pressed", "true");
        yield* page
          .expect(Locator.inside(selectionBar, Locator.text("Select downloads")))
          .toExist();
        yield* page.expect(Locator.className("fab")).toBeAbsent();
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("paused.mkv"));
        yield* page.expect(Locator.inside(selectionBar, Locator.text("2 selected"))).toExist();
        yield* page
          .expect(Locator.inside(selectionBar, inToolbar("Cancel 2 downloads")))
          .toHaveAttribute("aria-disabled", false);
        // The selection bar takes the status bar's place.
        yield* page.expect(status).toBeAbsent();

        // Unticking the last card leaves the mode.
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("paused.mkv"));
        yield* page.expect(selectionBar).toBeAbsent();
        yield* page.expect(tick("ubuntu.iso")).toBeAbsent();
        yield* page.expect(fab).toExist();

        // Clear leaves it too.
        yield* page.click(button("Select"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(button("Clear selection"));
        yield* page.expect(selectionBar).toBeAbsent();
        yield* page.expect(tick("queued.zip")).toBeAbsent();
        yield* page.expect(status).toExist();
      }),
    ));

  test("a long press selects the card; a short or moving one doesn't", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        const wait = (ms: number) => Effect.promise(() => Bun.sleep(ms));

        // Short: lifted before half a second.
        yield* page.fire(row("queued.zip"), "pointerdown", { x: 20, y: 20 });
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-pressing", "");
        yield* page.fire(row("queued.zip"), "pointerup", { x: 20, y: 20 });
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-pressing", false);
        yield* wait(700);
        yield* page.expect(selectionBar).toBeAbsent();

        // Moving: a scroll, not a hold.
        yield* page.fire(row("queued.zip"), "pointerdown", { x: 20, y: 20 });
        yield* page.fire(row("queued.zip"), "pointermove", { x: 20, y: 60 });
        yield* wait(700);
        yield* page.expect(selectionBar).toBeAbsent();

        // Held: selection mode, with this card ticked.
        yield* page.fire(row("queued.zip"), "pointerdown", { x: 20, y: 20 });
        yield* wait(700);
        yield* eventually(
          page.expect(Locator.inside(selectionBar, Locator.text("1 selected"))).toExist(),
        );
        yield* page.expect(tick("queued.zip")).toBeChecked(true);
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-selected", "");
      }),
    ));

  test("a hold that outlives the phone layout selects nothing", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.fire(row("queued.zip"), "pointerdown", { x: 20, y: 20 });
        yield* TestMediaQueries.set(PHONE, false);
        yield* TestHost.settle;
        yield* Effect.promise(() => Bun.sleep(700));
        yield* page.expect(tick("queued.zip")).toBeChecked(false);
        yield* page.expect(Locator.text("1 selected")).toBeAbsent();
      }),
    ));

  test("a wide window has no long press, no floating button and always its tick boxes", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.expect(fab).toBeAbsent();
        yield* page.expect(tick("queued.zip")).toExist();
        yield* page
          .expect(Locator.inside(Locator.className("top-bar"), button("Select")))
          .toBeAbsent();
      }),
    ));

  test("search is an icon that opens a field across the bar, and closes empty", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.expect(search).toBeAbsent();
        yield* page.click(button("Search downloads"));
        yield* page.expect(search).toBeFocused();
        yield* page.expect(button("Select")).toBeAbsent();
        yield* page.type(search, "paused");
        yield* page.expect(jobRows).toHaveCount(1);
        yield* page.click(button("Close search"));
        yield* page.expect(search).toBeAbsent();
        yield* page.expect(jobRows).toHaveCount(6);
        yield* page.press("/");
        yield* page.expect(search).toBeFocused();
      }),
    ));

  test("a card's bar carries its speed and time left", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(inRow("ubuntu.iso", Locator.text("8.0 MiB/s · 6m 24s left"))).toExist(),
        );
        yield* page
          .expect(inRow("queued.zip", Locator.text("left", { exact: false })))
          .toBeAbsent();
      }),
    ));
});

describe("Downloads: quiet rows", () => {
  test("a bar only for a job that runs, has bytes or is done", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        const bar = (name: string) => role("progressbar", { name: `Progress of ${name}` });
        yield* eventually(page.expect(bar("ubuntu.iso")).toExist());
        // Paused with bytes keeps its frozen bar and percent.
        yield* page.expect(bar("paused.mkv")).toHaveAttribute("value", "25");
        yield* page.expect(inRow("paused.mkv", Locator.text("25%"))).toExist();
        yield* page.expect(bar("done.pdf")).toHaveAttribute("value", "100");
        for (const name of ["queued.zip", "failed.bin", "cancelled.tar"]) {
          yield* page.expect(bar(name)).toBeAbsent();
          yield* page.expect(inRow(name, Locator.text("Not started"))).toExist();
        }
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-progress", "none");
        yield* page.expect(row("paused.mkv")).toHaveAttribute("data-progress", "bar");
      }),
    ));

  test("the meta line is one run: host · who added it · tags · error", () =>
    play(
      { jobs: [...EVERY_STATE, job({ id: "t", fileName: "t.mp3", tags: ["music", "live"] })] },
      (_, page) =>
        Effect.gen(function* () {
          const meta = (name: string) => inRow(name, Locator.className("meta"));
          yield* eventually(
            page.expect(meta("ubuntu.iso")).toHaveText("files.example.com · from laptop"),
          );
          yield* page
            .expect(meta("t.mp3"))
            .toHaveText("files.example.com · from dashboard · music, live");
          yield* page
            .expect(meta("t.mp3"))
            .toHaveAttribute("title", "files.example.com · from dashboard · #music, #live");
          yield* page
            .expect(meta("failed.bin"))
            .toHaveText("files.example.com · The server answered 404");
        }),
    ));
});

describe("Downloads: focus after the add dialog", () => {
  const fab = Locator.and(Locator.className("fab"), role("button", { name: "Add URL" }));

  test("Cancel, and the n key's dialog too, give focus back to Add URL", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.click(button("Add URL"));
        yield* page.click(button("Cancel"));
        yield* page.expect(addDialog).toBeAbsent();
        yield* page.expect(button("Add URL")).toBeFocused();
        yield* page.blur(button("Add URL"));
        yield* page.press("n");
        yield* page.expect(addDialog).toExist();
        yield* page.click(button("Cancel"));
        yield* page.expect(button("Add URL")).toBeFocused();
      }),
    ));

  test("on a phone, the floating button comes back with focus, after Cancel or an add", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.click(fab);
        yield* page.click(button("Cancel"));
        yield* page.expect(fab).toBeFocused();
        yield* page.click(fab);
        yield* page.type(address, "https://example.com/files/new.iso");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        yield* page.expect(fab).toBeFocused();
      }),
    ));
});

describe("Downloads: long press only on the card itself", () => {
  test("holding a button, the menu or the tick box doesn't select; holding the card does", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        const wait = Effect.promise(() => Bun.sleep(700));
        const selectionBar = Locator.className("selection-bar");
        for (const control of [button("Pause queued.zip"), button("More actions for queued.zip")]) {
          yield* page.fire(control, "pointerdown", { x: 20, y: 20 });
          // The control's cell takes the press, and nothing happens.
          yield* page.expectIgnored();
          yield* page.expect(row("queued.zip")).toHaveAttribute("data-pressing", false);
          yield* wait;
          yield* page.expect(selectionBar).toBeAbsent();
        }
        // The card's own text is the card.
        yield* page.fire(inRow("queued.zip", Locator.className("job-name")), "pointerdown", {
          x: 20,
          y: 20,
        });
        yield* wait;
        yield* eventually(
          page.expect(Locator.inside(selectionBar, Locator.text("1 selected"))).toExist(),
        );
      }),
    ));
});

describe("Downloads: sorting the cards", () => {
  test("the view header's Sort menu picks the column and direction, in the address", () =>
    playApp({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        const sortButton = button("Sort: Added");
        yield* page.expect(Locator.inside(Locator.className("compact-sort"), sortButton)).toExist();
        yield* page.click(sortButton);
        yield* page
          .expect(role("menuitemradio", { name: "Added" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page
          .expect(role("menuitemradio", { name: "Descending" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page.click(role("menuitemradio", { name: "Name" }));
        yield* eventually(page.expect(button("Sort: Name")).toExist());
        expect(order(page)).toEqual([
          "cancelled",
          "done",
          "failed",
          "paused",
          "queued",
          "downloading",
        ]);
        const byName = yield* currentRoute;
        expect(byName._tag === "Downloads" && byName.search).toEqual({
          view: "all",
          sort: "name",
          dir: "asc",
        });
        yield* page.expect(Locator.text("Sorted by name, ascending.")).toExist();

        yield* page.click(button("Sort: Name"));
        yield* page.click(role("menuitemradio", { name: "Descending" }));
        yield* eventually(
          Effect.sync(() =>
            expect(order(page)).toEqual([
              "downloading",
              "queued",
              "paused",
              "failed",
              "done",
              "cancelled",
            ]),
          ),
        );
      }),
    ));

  test("shows only while the list is cards", async () => {
    // The test host draws no CSS: the stylesheet keeps the control hidden but in the card width.
    const css = await Bun.file(new URL("../../styles.css", import.meta.url)).text();
    expect(css).toMatch(/\.compact-sort \{\s*display: none;\s*\}/);
    expect(css).toMatch(
      /@container panel \(width < 50rem\) \{\s*\.compact-sort \{\s*display: block;/,
    );
    // It shows wider than the cards begin (47.5rem on the list), so the scrollbar leaves no gap.
    expect(css).toMatch(/@container list \(width < 47\.5rem\)/);
    // With it in the header, the header's own width must not widen the page on a phone.
    expect(css).toMatch(/\.panel-body \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  });
});

describe("Downloads: each target of a bulk action answers for itself", () => {
  test("a mixed cancel says which were refused and which got no answer; they stay ticked", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.refuse.set("/api/jobs/queued/cancel", {
          error: "InvalidJobState",
          detail: "Job queued is done",
        });
        server.state.drop.add("/api/jobs/paused/cancel");
        yield* page.click(tickAll);
        yield* page.click(inToolbar("Cancel 3 downloads"));
        yield* page.click(button("Cancel downloads"));
        const report = Locator.attr("data-report");
        yield* eventually(
          page
            .expect(report)
            .toHaveText(
              "Cancelled 1 of 3. Not cancelled: queued.zip (refused: Job queued is done. The list shows its state now), paused.mkv (no answer: it may or may not have been cancelled).",
            ),
        );
        yield* page.expect(report).toHaveAttribute("data-report", "partial");
        yield* page.expect(tick("queued.zip")).toBeChecked(true);
        yield* page.expect(tick("paused.mkv")).toBeChecked(true);
        server.state.refuse.clear();
        server.state.drop.clear();
      }),
    ));

  test("a single row's cancel during a bulk pause reports alone; the batch still reports", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        for (const id of ["downloading", "queued"]) {
          server.state.slow.set(`/api/jobs/${id}/pause`, 800);
        }
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        yield* page.expect(Locator.attr("data-pending")).toExist();

        // A second bulk action waits: the toolbar's buttons are disabled, and say why.
        yield* page.expect(inToolbar("Pause 2 downloads")).toHaveAttribute("aria-disabled", "true");
        yield* page
          .expect(Locator.attr("data-pending"))
          .toHaveText("Waiting for 2 answers; the next bulk action can start after.");

        // Meanwhile a single row's cancel goes through and reports on its own.
        yield* page.click(more("paused.mkv"));
        yield* page.click(menuItem("paused.mkv", "Cancel"));
        yield* page.click(button("Cancel download"));
        yield* eventually(page.expect(inRow("paused.mkv", Locator.text("Cancelled"))).toExist());
        yield* page.expect(Locator.attr("data-report")).toBeAbsent();

        // The batch's own answers still make its report.
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Paused 2 downloads."),
        );
        yield* page.expect(Locator.attr("data-pending")).toBeAbsent();
        server.state.slow.clear();
      }),
    ));

  test("a single row's cancel on a batch target doesn't fill its slot; the pause reply does", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        for (const id of ["downloading", "queued"]) {
          server.state.slow.set(`/api/jobs/${id}/pause`, 900);
        }
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        // Cancel ubuntu.iso alone, while its pause is still on its way.
        yield* page.click(more("ubuntu.iso"));
        yield* page.click(menuItem("ubuntu.iso", "Cancel"));
        yield* page.click(button("Cancel download"));
        yield* eventually(page.expect(inRow("ubuntu.iso", Locator.text("Cancelled"))).toExist());
        yield* page
          .expect(Locator.attr("data-pending"))
          .toHaveText("Waiting for 2 answers; the next bulk action can start after.");
        // Both requests for ubuntu.iso run: one group key never cuts another (`concurrent`).
        expect(server.requests).toContain("POST /api/jobs/downloading/cancel");
        // The pause, reaching a cancelled job, is refused, and the report says so.
        yield* eventually(
          page
            .expect(Locator.attr("data-report"))
            .toHaveText(
              "Paused 1 of 2. Not paused: ubuntu.iso (refused: Not possible while the job is cancelled. The list shows its state now).",
            ),
        );
        expect(server.requests).toContain("POST /api/jobs/downloading/pause");
        server.state.slow.clear();
      }),
    ));

  test("a single row's refusal after its job answered in a batch still shows", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.slow.set("/api/jobs/queued/pause", 900);
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        yield* eventually(page.expect(button("Resume ubuntu.iso")).toExist());
        server.state.refuse.set("/api/jobs/downloading/resume", {
          error: "InvalidJobState",
          detail: "Job downloading is cancelled",
        });
        yield* page.click(button("Resume ubuntu.iso"));
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText("Job downloading is cancelled. The list shows its state now."),
        );
        server.state.slow.clear();
        server.state.refuse.clear();
      }),
    ));

  test("each failure is classed by its status: refused, incomplete, or no answer", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.refuse.set("/api/jobs/downloading/cancel", {
          error: "InvalidJobState",
          detail: "Job downloading is done",
        });
        server.state.fail.set("/api/jobs/queued/cancel", 500);
        server.state.drop.add("/api/jobs/paused/cancel");
        yield* page.click(tickAll);
        yield* page.click(inToolbar("Cancel 3 downloads"));
        yield* page.click(button("Cancel downloads"));
        yield* eventually(
          page
            .expect(Locator.attr("data-report", "failure"))
            .toHaveText(
              "Cancelled 0 of 3. Not cancelled: ubuntu.iso (refused: Job downloading is done. The list shows its state now), queued.zip (failed or incomplete: it may be partly done; check the list), paused.mkv (no answer: it may or may not have been cancelled).",
            ),
        );
        for (const name of ["ubuntu.iso", "queued.zip", "paused.mkv"]) {
          yield* page.expect(tick(name)).toBeChecked(true);
        }
        server.state.refuse.clear();
        server.state.fail.clear();
        server.state.drop.clear();
      }),
    ));

  test("a new bulk action empties the live region, so the same words are said again", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        const live = Locator.className("live-region");
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        yield* eventually(page.expect(live).toHaveText("Paused 2 downloads."));
        server.state.slow.set("/api/jobs/downloading/resume", 600);
        server.state.slow.set("/api/jobs/queued/resume", 600);
        yield* eventually(page.expect(inToolbar("Resume 2 downloads")).toExist());
        yield* page.click(inToolbar("Resume 2 downloads"));
        yield* page.expect(live).toHaveText("");
        yield* eventually(page.expect(live).toHaveText("Resumed 2 downloads."));
        server.state.slow.clear();
      }),
    ));

  test("a batch past its deadline reports its silent targets as no answer, and opens the gate", () =>
    play({ jobs: EVERY_STATE, batchDeadline: 400 }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.slow.set("/api/jobs/queued/pause", 1500);
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        yield* page.expect(Locator.attr("data-pending")).toExist();
        yield* eventually(
          page
            .expect(Locator.attr("data-report"))
            .toHaveText(
              "Paused 1 of 2. Not paused: queued.zip (no answer: it may or may not have been paused).",
            ),
        );
        yield* page.expect(Locator.attr("data-pending")).toBeAbsent();
        // The gate is open: a bulk action can start again.
        yield* page
          .expect(inToolbar(/^Cancel \d downloads?$/))
          .toHaveAttribute("aria-disabled", false);
        // The late pause reply, carrying the old batch id, changes nothing in the report.
        yield* Effect.promise(() => Bun.sleep(1400));
        yield* page
          .expect(Locator.attr("data-report"))
          .toHaveText(
            "Paused 1 of 2. Not paused: queued.zip (no answer: it may or may not have been paused).",
          );
        server.state.slow.clear();
      }),
    ));

  test("Stop waiting ends the wait at once, the same way", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.slow.set("/api/jobs/queued/pause", 1500);
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        yield* eventually(
          page
            .expect(Locator.attr("data-pending"))
            .toHaveText("Waiting for 1 answer; the next bulk action can start after."),
        );
        yield* page.click(button("Stop waiting"));
        yield* page
          .expect(Locator.attr("data-report"))
          .toHaveText(
            "Paused 1 of 2. Not paused: queued.zip (no answer: it may or may not have been paused).",
          );
        yield* page.expect(Locator.attr("data-pending")).toBeAbsent();
        yield* page.expect(tick("queued.zip")).toBeChecked(true);
        server.state.slow.clear();
      }),
    ));

  test("more than five failures: Show all opens every name with its class", () =>
    play(
      {
        jobs: Array.from({ length: 7 }, (_, index) =>
          job({ id: `j${index}`, fileName: `file-${index}.iso` }),
        ),
      },
      (server, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(7));
          for (let index = 0; index < 7; index += 1) {
            if (index === 6) server.state.fail.set(`/api/jobs/j${index}/pause`, 500);
            else if (index % 2 === 0) server.state.drop.add(`/api/jobs/j${index}/pause`);
            else
              server.state.refuse.set(`/api/jobs/j${index}/pause`, {
                error: "InvalidJobState",
                detail: `Job j${index} is done`,
              });
          }
          yield* page.click(tickAll);
          yield* page.click(inToolbar("Pause 7 downloads"));
          const live = Locator.className("live-region");
          yield* eventually(page.expect(Locator.attr("data-report", "failure")).toExist());
          const short = Locator.all(page.root.container, live).map(textOfNode).join("");
          expect(short.endsWith(", and 2 more.")).toBe(true);
          const toggle = button("Show all 7");
          yield* page.expect(toggle).toHaveAttribute("aria-expanded", "false");
          yield* page
            .expect(role("list", { name: "Every download that didn't succeed" }))
            .toBeAbsent();
          yield* page.click(toggle);
          yield* page.expect(button("Show fewer")).toHaveAttribute("aria-expanded", "true");
          const list = role("list", { name: "Every download that didn't succeed" });
          yield* page.expect(Locator.inside(list, role("listitem"))).toHaveCount(7);
          yield* page
            .expect(
              Locator.inside(
                list,
                Locator.and(
                  role("listitem"),
                  Locator.text(
                    "file-5.iso — refused: Job j5 is done. The list shows its state now",
                  ),
                ),
              ),
            )
            .toExist();
          yield* page
            .expect(
              Locator.inside(
                list,
                Locator.and(
                  role("listitem"),
                  Locator.text(
                    "file-6.iso — failed or incomplete: it may be partly done; check the list",
                  ),
                ),
              ),
            )
            .toExist();
          yield* page
            .expect(
              Locator.inside(
                list,
                Locator.and(
                  role("listitem"),
                  Locator.text("file-4.iso — no answer: it may or may not have been paused"),
                ),
              ),
            )
            .toExist();
          // The live region keeps the short text.
          expect(Locator.all(page.root.container, live).map(textOfNode).join("")).toBe(short);
          server.state.fail.clear();
          server.state.drop.clear();
          server.state.refuse.clear();
        }),
    ));

  test("all done is a short status", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(inToolbar("Pause 2 downloads"));
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Paused 2 downloads."),
        );
      }),
    ));

  test("a single row's failure keeps its own banner", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.refuse.set("/api/jobs/downloading/pause", {
          error: "InvalidJobState",
          detail: "Job downloading is done",
        });
        yield* page.click(button("Pause ubuntu.iso"));
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText("Job downloading is done. The list shows its state now."),
        );
        yield* page.expect(Locator.attr("data-report")).toBeAbsent();
        server.state.refuse.clear();
      }),
    ));
});

describe("Downloads: the server", () => {
  test("unreachable: a banner, and the old list stays", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.offline = true;
        yield* page.click(button("Refresh the list"));
        yield* eventually(
          page
            .expect(Locator.text("Can't reach the server. These may be out of date; trying again…"))
            .toExist(),
        );
        yield* page.expect(jobRows).toHaveCount(6);
        // When the list shown was fetched stays said.
        yield* page.expect(Locator.text("Updated ", { exact: false })).toExist();
        server.state.offline = false;
        yield* page.click(button("Refresh the list"));
        yield* eventually(
          page
            .expect(Locator.text("Can't reach the server. These may be out of date; trying again…"))
            .toBeAbsent(),
        );
      }),
    ));

  test(
    "asks again while visible, and stops while the tab is hidden",
    () =>
      play({ jobs: EVERY_STATE }, (server, page) =>
        Effect.gen(function* () {
          const before = listings(server);
          yield* Effect.promise(() => Bun.sleep(1800));
          expect(listings(server)).toBeGreaterThan(before);

          yield* TestHost.setVisible(false);
          yield* Effect.promise(() => Bun.sleep(100));
          const hidden = listings(server);
          yield* Effect.promise(() => Bun.sleep(2000));
          expect(listings(server)).toBe(hidden);

          // Back in view, the stale list is fetched at once; a step lets TestHost run it.
          yield* TestHost.setVisible(true);
          yield* eventually(page.expect(jobRows).toHaveCount(6));
          yield* Effect.promise(() => Bun.sleep(100));
          expect(listings(server)).toBeGreaterThan(hidden);
        }),
      ),
    15_000,
  );
});

/** Every element under `node`, depth first. */
const elements = (node: TestHost.TestNode): ReadonlyArray<TestHost.TestElement> =>
  node._tag === "Text" ? [] : [node, ...node.children.flatMap(elements)];

/** The text under `node`. */
const textOf = (node: TestHost.TestNode): string =>
  node._tag === "Text" ? node.text : node.children.map(textOf).join("");

describe("Downloads: tooltips where the browser has hint popovers", () => {
  /** Stands in a browser that opens `popover="hint"` on `interestfor`, while `program` runs. */
  const withNativeHints = async <A>(program: () => Promise<A>): Promise<A> => {
    Object.defineProperty(globalThis, "HTMLButtonElement", {
      configurable: true,
      value: class {
        get interestForElement() {
          return null;
        }
      },
    });
    try {
      return await program();
    } finally {
      Reflect.deleteProperty(globalThis, "HTMLButtonElement");
    }
  };

  test("every row's buttons point at that row's own hint", () =>
    withNativeHints(() =>
      play({ jobs: EVERY_STATE }, (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(6));
          const all = elements(page.root.container);
          const hints = all.filter((element) => element.attrs["popover"] === "hint");
          const buttons = all.filter((element) => element.attrs["interestfor"] !== undefined);
          // Three rows have a pause or resume, six a menu, and the toolbar four buttons.
          expect(buttons.length).toBeGreaterThanOrEqual(13);
          const ids = hints.map((hint) => hint.attrs["id"]);
          expect(new Set(ids).size).toBe(ids.length);
          for (const each of buttons) {
            const own = hints.filter((hint) => hint.attrs["id"] === each.attrs["interestfor"]);
            expect(own).toHaveLength(1);
            expect(textOf(own[0]!)).toBe(each.attrs["aria-label"]!);
          }
          // Two rows with the same action get two different hints.
          for (const pattern of [/^(Pause|Resume) /, /^More actions for /]) {
            const same = buttons.filter((each) => pattern.test(each.attrs["aria-label"]!));
            expect(same.length).toBeGreaterThanOrEqual(3);
            expect(new Set(same.map((each) => each.attrs["interestfor"])).size).toBe(same.length);
          }
          // No `title` as well: the popover is the tooltip.
          expect(buttons.every((each) => each.attrs["title"] === undefined)).toBe(true);
        }),
      ),
    ));

  test("jobs with the same file name still get different hints", () =>
    withNativeHints(() =>
      play(
        {
          jobs: [
            job({ id: "one", fileName: "same.iso", state: "downloading" }),
            job({ id: "two", fileName: "same.iso", state: "downloading" }),
          ],
        },
        (_, page) =>
          Effect.gen(function* () {
            yield* eventually(page.expect(jobRows).toHaveCount(2));
            for (const label of ["Pause same.iso", "More actions for same.iso"]) {
              const targets = elements(page.root.container)
                .filter((element) => element.attrs["aria-label"] === label)
                .map((element) => element.attrs["interestfor"]);
              expect(targets).toHaveLength(2);
              expect(targets[0]).not.toBe(targets[1]);
            }
          }),
      ),
    ));

  test("without them the browser's own title is the tooltip", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        yield* page.expect(button("Pause ubuntu.iso")).toHaveAttribute("title", "Pause ubuntu.iso");
        const all = elements(page.root.container);
        expect(all.some((element) => element.attrs["interestfor"] !== undefined)).toBe(false);
      }),
    ));
});

describe("sourceLabel", () => {
  const laptop = { id: 1, name: "laptop", createdAt: "", lastUsedAt: null, revokedAt: null };
  test("names the key, the dashboard, or nothing for old jobs", () => {
    expect(sourceLabel(job({ id: "a", createdBy: "laptop", createdByKeyId: 1 }), [laptop])).toBe(
      "from laptop",
    );
    expect(
      sourceLabel(job({ id: "a", createdBy: "laptop", createdByKeyId: 1 }), [
        { ...laptop, revokedAt: "2026-12-21T00:00:00.000Z" },
      ]),
    ).toBe("from laptop (revoked)");
    // A new key with the old name is another key.
    expect(
      sourceLabel(job({ id: "a", createdBy: "laptop", createdByKeyId: 1 }), [
        { ...laptop, revokedAt: "2026-12-21T00:00:00.000Z" },
        { ...laptop, id: 3 },
      ]),
    ).toBe("from laptop (revoked)");
    expect(sourceLabel(job({ id: "a" }), [])).toBe("from dashboard");
    expect(sourceLabel(job({ id: "a", createdBy: null }), [])).toBeNull();
  });
});

/** A model as the page starts, with what a test changes. */
const model = (fields: Partial<Model> = {}): Model => ({
  form: AddValidation.init({ url: "", fileName: "", tags: "" }),
  adding: false,
  addOpen: false,
  notice: Notice.Idle(),
  selected: [],
  confirming: null,
  batch: null,
  report: null,
  batchCount: 0,
  reportOpen: false,
  trackingEnded: false,
  actionError: null,
  announcement: "",
  menuFor: null,
  query: "",
  highlight: null,
  now: 0,
  compact: false,
  searchOpen: false,
  selecting: false,
  pressing: null,
  pressCount: 0,
  ...fields,
});

const pending = {
  id: 2,
  action: "pause" as const,
  targets: [
    { id: "a", name: "a.iso" },
    { id: "b", name: "b.iso" },
  ],
  results: [],
};

describe("Downloads: replies and their batch", () => {
  test("a late reply from a batch already reported is ignored", () => {
    const now = model({ batch: pending, batchCount: 2 });
    expect(withResult(now, 1, { id: "a", outcome: "done", reason: "" })).toBe(now);
    expect(withResult(now, 2, { id: "a", outcome: "done", reason: "" }).batch?.results).toEqual([
      { id: "a", outcome: "done", reason: "" },
    ]);
  });

  test("Back or forward drops a pending batch, and says tracking ended", () => {
    expect(DownloadsNoDeps.definition.restore).toBe(restoreDownloads);
    const restored = restoreDownloads(model({ batch: pending, batchCount: 2 }));
    expect(restored.batch).toBeNull();
    expect(restored.trackingEnded).toBe(true);
    // With nothing pending there is nothing to say.
    expect(restoreDownloads(model()).trackingEnded).toBe(false);
  });
});

/** The text under a node of the test host. */
function textOfNode(node: TestHost.TestNode): string {
  return node._tag === "Text" ? node.text : node.children.map(textOfNode).join("");
}
