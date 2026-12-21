import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { EVERY_STATE, eventually, job, type ServerSetup, testServer } from "../../testing.ts";
import { countByFilter, Downloads, sourceLabel } from "./Downloads.ts";

const role = HtmlLocator.role;
const row = (name: string) => role("listitem", { name });
const inRow = (name: string, locator: Locator.Locator) => Locator.inside(row(name), locator);
const button = (name: string) => role("button", { name });
const address = role("textbox", { name: "Address" });
const fileName = role("textbox", { name: "File name (optional)" });

/** Runs `program` with the downloads page over the real app in memory, signed in. */
/** Mounts the page. */
const mount = HtmlPlay.make(Downloads, {});

const play = <E>(
  setup: ServerSetup & {
    readonly prepare?: (server: ReturnType<typeof testServer>) => Promise<void>;
  },
  program: (
    server: ReturnType<typeof testServer>,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.prepare) yield* Effect.promise(() => setup.prepare!(server));
      const page = yield* mount;
      yield* eventually(page.expect(role("heading", { name: "Downloads" })).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** How often the jobs were listed. */
const listings = (server: ReturnType<typeof testServer>) =>
  server.requests.filter((request) => request === "GET /api/jobs").length;

describe("Downloads: the list", () => {
  test("shows every job with its state, newest first", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(role("listitem")).toHaveCount(6));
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
      }),
    ));

  test("shows progress, size, speed and time left of a running job", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page
            .expect(role("progressbar", { name: "Progress of ubuntu.iso" }))
            .toHaveAttribute("value", "25"),
        );
        yield* page.expect(inRow("ubuntu.iso", Locator.text("25% · 1.0 GiB of 4.0 GiB"))).toExist();
        yield* page.expect(inRow("ubuntu.iso", Locator.text("8.0 MiB/s · 6m 24s left"))).toExist();
        yield* page
          .expect(role("progressbar", { name: "Progress of done.pdf" }))
          .toHaveAttribute("value", "100");
      }),
    ));

  test("says which key added a job", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(inRow("ubuntu.iso", Locator.text("from laptop"))).toExist());
        yield* page.expect(inRow("paused.mkv", Locator.text("from desktop"))).toExist();
        yield* page.expect(inRow("done.pdf", Locator.text("from dashboard"))).toExist();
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

  test("is empty, with a hint, before the first download", () =>
    play({}, (_, page) => eventually(page.expect(Locator.text("No downloads yet.")).toExist())));
});

describe("Downloads: filters", () => {
  test("count the jobs of each filter, and show only those", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        for (const [label, count] of [
          ["All", 6],
          ["Active", 2],
          ["Paused", 1],
          ["Done", 1],
          ["Failed", 1],
          ["Cancelled", 1],
        ] as const) {
          yield* eventually(page.expect(role("radio", { name: `${label} ${count}` })).toExist());
        }
        yield* page.click(role("radio", { name: "Active 2" }));
        yield* page.expect(role("listitem")).toHaveCount(2);
        yield* page.expect(row("ubuntu.iso")).toExist();
        yield* page.expect(row("queued.zip")).toExist();
        yield* page.click(role("radio", { name: "Paused 1" }));
        yield* page.expect(role("listitem")).toHaveCount(1);
        yield* page.expect(row("paused.mkv")).toExist();
      }),
    ));

  test("counts by the server's rules", () => {
    expect(countByFilter(EVERY_STATE)).toEqual({
      all: 6,
      active: 2,
      paused: 1,
      done: 1,
      failed: 1,
      cancelled: 1,
    });
  });
});

describe("Downloads: actions", () => {
  test("offer only what each state allows", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(button("Pause ubuntu.iso")).toExist());
        yield* page.expect(button("Cancel ubuntu.iso")).toExist();
        yield* page.expect(button("Pause queued.zip")).toExist();
        yield* page.expect(button("Resume paused.mkv")).toExist();
        yield* page.expect(button("Pause paused.mkv")).toBeAbsent();
        for (const name of ["done.pdf", "failed.bin", "cancelled.tar"]) {
          yield* page.expect(inRow(name, role("button"))).toBeAbsent();
        }
      }),
    ));

  test("pause and resume a job", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(button("Pause ubuntu.iso")).toExist());
        yield* page.click(button("Pause ubuntu.iso"));
        yield* eventually(page.expect(button("Resume ubuntu.iso")).toExist());
        yield* page.expect(inRow("ubuntu.iso", Locator.text("Paused"))).toExist();
        yield* page.click(button("Resume ubuntu.iso"));
        yield* eventually(page.expect(inRow("ubuntu.iso", Locator.text("Queued"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/downloading/pause");
        expect(server.requests).toContain("POST /api/jobs/downloading/resume");
      }),
    ));

  test("cancel asks first in a dialog, and Keep changes nothing", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "Cancel this download?" });
        yield* eventually(page.expect(button("Cancel queued.zip")).toExist());
        yield* page.click(button("Cancel queued.zip"));
        yield* page.expect(dialog).toExist();
        yield* page.expect(Locator.inside(dialog, Locator.text("queued.zip stops"))).toExist();
        yield* page.click(button("Keep downloading"));
        yield* page.expect(dialog).toBeAbsent();
        expect(server.requests).not.toContain("POST /api/jobs/queued/cancel");

        yield* page.click(button("Cancel queued.zip"));
        yield* page.click(button("Cancel download"));
        yield* eventually(page.expect(inRow("queued.zip", Locator.text("Cancelled"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/queued/cancel");
      }),
    ));
});

describe("Downloads: adding a link", () => {
  test("adds it and says so", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.type(address, "https://example.com/files/big.iso");
        yield* page.type(fileName, "renamed.iso");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(role("status")).toHaveText("Added renamed.iso."));
        yield* eventually(page.expect(row("renamed.iso")).toExist());
        yield* page.expect(inRow("renamed.iso", Locator.text("from dashboard"))).toExist();
        yield* page.expect(address).toHaveValue("");
        expect(server.requests).toContain("POST /api/jobs");
      }),
    ));

  test("a refused address is explained", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.type(address, "http://127.0.0.1/secret.txt");
        yield* page.click(button("Add download"));
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText(
              "127.0.0.1 is a private or local address. Hoard only downloads from the public internet, unless the server's ALLOWED_HOSTS lists the host.",
            ),
        );
      }),
    ));

  test("an address that is not http or https is caught before sending", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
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
});

describe("Downloads: polling", () => {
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
          yield* eventually(page.expect(role("listitem")).toHaveCount(6));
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
          yield* eventually(page.expect(role("listitem")).toHaveCount(6));
          const all = elements(page.root.container);
          const hints = all.filter((element) => element.attrs["popover"] === "hint");
          const buttons = all.filter((element) => element.attrs["interestfor"] !== undefined);
          // Downloading, queued and paused rows each have two icon buttons.
          expect(buttons.length).toBeGreaterThanOrEqual(6);
          const ids = hints.map((hint) => hint.attrs["id"]);
          expect(new Set(ids).size).toBe(ids.length);
          for (const each of buttons) {
            const own = hints.filter((hint) => hint.attrs["id"] === each.attrs["interestfor"]);
            expect(own).toHaveLength(1);
            expect(textOf(own[0]!)).toBe(each.attrs["aria-label"]!);
          }
          // Two rows with the same action get two different hints.
          const pauses = buttons.filter((each) =>
            /^(Pause|Resume) /.test(each.attrs["aria-label"]!),
          );
          expect(new Set(pauses.map((each) => each.attrs["interestfor"])).size).toBe(pauses.length);
          const cancels = buttons.filter((each) => /^Cancel /.test(each.attrs["aria-label"]!));
          expect(new Set(cancels.map((each) => each.attrs["interestfor"])).size).toBe(
            cancels.length,
          );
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
            yield* eventually(page.expect(role("listitem")).toHaveCount(2));
            const targets = elements(page.root.container)
              .filter((element) => element.attrs["aria-label"] === "Pause same.iso")
              .map((element) => element.attrs["interestfor"]);
            expect(targets).toHaveLength(2);
            expect(targets[0]).not.toBe(targets[1]);
          }),
      ),
    ));

  test("without them the browser's own title is the tooltip", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(role("listitem")).toHaveCount(6));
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
