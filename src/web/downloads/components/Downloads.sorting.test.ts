/** The downloads page: sorting by the column heads and by the cards' Sort menu. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually } from "../../testing.ts";
import { button, currentRoute, order, playApp, role } from "../testing.ts";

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
