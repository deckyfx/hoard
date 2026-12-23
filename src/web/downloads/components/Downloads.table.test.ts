/** The downloads page's table: rows, views, quiet rows and per-row tooltips. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator, type TestHost } from "effect/ui/testing";

import { AppRoute } from "../../routes.ts";
import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { DownloadsNoDeps } from "./Downloads.ts";
import { button, inRow, jobRows, order, play, role, row } from "../testing.ts";

describe("Downloads: the table", () => {
  test("shows every job with its state, newest first", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        expect(order(page)).toEqual(EVERY_STATE.map((one) => one.id));
        for (const [name, state] of [
          ["ubuntu.iso", "Downloading"],
          ["queued.zip", "Queued"],
          ["paused.mkv", "Paused"],
          ["done.pdf", "Done"],
          ["failed.bin", "Failed"],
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
            .toHaveAttribute("aria-valuenow", "25"),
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
          .toHaveAttribute("aria-valuenow", "100");
      }),
    ));

  test("sweeps the bar of a running download of unknown size", () =>
    play(
      { jobs: [job({ id: "stream", fileName: "live.ts", state: "downloading", doneBytes: 2048 })] },
      (_, page) =>
        Effect.gen(function* () {
          const bar = role("progressbar", { name: "Progress of live.ts" });
          yield* eventually(page.expect(bar).toExist());
          yield* page.expect(bar).toHaveAttribute("aria-valuenow", false);
          yield* page.expect(bar).toHaveAttribute("data-indeterminate", "");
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

  test("names the key of a job whose key was deleted, and says it was", () =>
    play({ jobs: EVERY_STATE, prepare: (server) => server.deleteKey("desktop") }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(inRow("paused.mkv", Locator.text("from desktop (deleted)"))).toExist(),
        );
        yield* page.expect(inRow("ubuntu.iso", Locator.text("from laptop"))).toExist();
        yield* page.expect(inRow("ubuntu.iso", Locator.text("from laptop (deleted)"))).toBeAbsent();
        yield* page.expect(inRow("done.pdf", Locator.text("from dashboard"))).toExist();
      }),
    ));

  test("rows show while the key list has not loaded, and call no key deleted", () =>
    play(
      {
        jobs: EVERY_STATE,
        prepare: async (server) => {
          await server.deleteKey("desktop");
          // The key list never arrives: the jobs must not wait for it.
          server.state.fail.set("/api/keys", 500);
        },
      },
      (server, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(5));
          yield* page.expect(inRow("paused.mkv", Locator.text("from desktop"))).toExist();
          yield* page.expect(inRow("ubuntu.iso", Locator.text("from laptop"))).toExist();
          yield* page.expect(Locator.text("(deleted)", { exact: false })).toBeAbsent();
          expect(server.requests).toContain("GET /api/keys");
        }),
    ));

  test("a key made after the page loaded names its jobs once the list is refreshed", () =>
    play(
      {
        jobs: [
          ...EVERY_STATE,
          job({ id: "tablet", fileName: "tablet.bin", createdBy: "tablet", createdByKeyId: 3 }),
        ],
      },
      (server, page) =>
        Effect.gen(function* () {
          // Key 3 does not exist yet, so the loaded key list cannot name it.
          yield* eventually(
            page.expect(inRow("tablet.bin", Locator.text("from tablet (deleted)"))).toExist(),
          );
          yield* Effect.promise(() => server.createKey("tablet"));
          yield* page.click(button("Refresh the list"));
          yield* eventually(page.expect(Locator.text("from tablet (deleted)")).toBeAbsent());
          yield* page.expect(inRow("tablet.bin", Locator.text("from tablet"))).toExist();
        }),
    ));

  test("sums up the view under its title", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(Locator.text("5 items · 4.0 GiB total · 1 downloading")).toExist(),
        );
        yield* page.expect(Locator.text("1 downloading · 1 queued · 1 paused")).toExist();
        yield* page.expect(Locator.text("Updated ", { exact: false })).toExist();
        // No limit is set: the status bar says nothing of one.
        yield* page.expect(Locator.attr("data-limit")).toBeAbsent();
      }),
    ));

  test("the status bar shows the speed limit when one is set", () =>
    play({ jobs: EVERY_STATE, prepare: (server) => server.setLimit(1024 ** 2) }, (_, page) =>
      eventually(page.expect(Locator.attr("data-limit")).toHaveText("Limit: 1 MiB/s")),
    ));
});

describe("Downloads: views", () => {
  for (const [view, title, ids] of [
    ["unfinished", "Unfinished", ["downloading", "queued", "paused", "failed"]],
    ["finished", "Finished", ["done"]],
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
    play({ jobs: [job({ id: "a", fileName: "a.zip" })], view: "finished" }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(Locator.text("Nothing has finished yet.")).toExist());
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
          .keepPending("keys")
          .keepPending("settings");
      }).pipe(Effect.scoped),
    ));
});

describe("Downloads: quiet rows", () => {
  test("a bar only for a job that runs, has bytes or is done", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        const bar = (name: string) => role("progressbar", { name: `Progress of ${name}` });
        yield* eventually(page.expect(bar("ubuntu.iso")).toExist());
        // Paused with bytes keeps its frozen bar and percent.
        yield* page.expect(bar("paused.mkv")).toHaveAttribute("aria-valuenow", "25");
        yield* page.expect(inRow("paused.mkv", Locator.text("25%"))).toExist();
        yield* page.expect(bar("done.pdf")).toHaveAttribute("aria-valuenow", "100");
        for (const name of ["queued.zip", "failed.bin"]) {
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
          yield* eventually(page.expect(jobRows).toHaveCount(5));
          const all = elements(page.root.container);
          const hints = all.filter((element) => element.attrs["popover"] === "hint");
          const buttons = all.filter((element) => element.attrs["interestfor"] !== undefined);
          // Three rows have a pause or resume, five a menu, and the top bar Refresh.
          expect(buttons.length).toBeGreaterThanOrEqual(9);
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
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.expect(button("Pause ubuntu.iso")).toHaveAttribute("title", "Pause ubuntu.iso");
        const all = elements(page.root.container);
        expect(all.some((element) => element.attrs["interestfor"] !== undefined)).toBe(false);
      }),
    ));
});
