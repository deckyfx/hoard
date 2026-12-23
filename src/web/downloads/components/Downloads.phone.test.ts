/** The downloads page: the phone layout: cards, selection mode and the long press. */
import { describe, test } from "bun:test";
import { Effect } from "effect";
import { TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { PHONE } from "../../shell/Panel.ts";
import { EVERY_STATE, eventually } from "../../testing.ts";
import {
  addDialog,
  button,
  inRow,
  inToolbar,
  jobRows,
  play,
  role,
  row,
  search,
  tick,
  toolbar,
} from "../testing.ts";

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
