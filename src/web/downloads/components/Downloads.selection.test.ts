/** The downloads page: ticking rows and the bulk toolbar. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually } from "../../testing.ts";
import {
  button,
  inRow,
  inToolbar,
  jobRows,
  play,
  role,
  row,
  search,
  tick,
  tickAll,
} from "../testing.ts";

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
