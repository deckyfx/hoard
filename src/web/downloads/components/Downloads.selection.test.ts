/** The downloads page: ticking rows, the top bar's actions on all, With selected and Clear list. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually, job } from "../../testing.ts";
import {
  button,
  inRow,
  jobRows,
  play,
  removeDialog,
  role,
  row,
  search,
  tick,
  tickAll,
  withSelected,
} from "../testing.ts";

/** Requests of one kind, sorted, so batches compare in any order. */
const sent = (requests: ReadonlyArray<string>, pattern: RegExp) =>
  requests.filter((request) => pattern.test(request)).toSorted();

describe("Downloads: selection", () => {
  test("the head box selects every shown row, and shows a partial choice", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.expect(tickAll).toBeChecked(false);
        yield* page.expect(tickAll).toHaveAttribute("data-mixed", false);
        // Nothing ticked: no With selected.
        yield* page.expect(withSelected).toBeAbsent();

        yield* page.click(tick("queued.zip"));
        yield* page.expect(tickAll).toBeChecked(false);
        yield* page.expect(tickAll).toHaveAttribute("data-mixed", "");
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-selected", "");
        yield* page.expect(Locator.text("1 selected")).toExist();
        yield* page.expect(withSelected).toHaveText("With selected (1)");
        // A wide window keeps its top bar and status bar; the selection bar is a phone's.
        yield* page.expect(Locator.className("selection-bar")).toBeAbsent();

        yield* page.click(tickAll);
        yield* page.expect(tickAll).toBeChecked(true);
        yield* page.expect(tickAll).toHaveAttribute("data-mixed", false);
        yield* page.expect(Locator.text("5 selected")).toExist();
        yield* page.expect(withSelected).toHaveText("With selected (5)");

        yield* page.click(tickAll);
        yield* page.expect(tickAll).toBeChecked(false);
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-selected", false);
        yield* page.expect(Locator.text(" selected", { exact: false })).toBeAbsent();
        yield* page.expect(withSelected).toBeAbsent();
      }),
    ));
});

describe("Downloads: Resume all and Pause all", () => {
  test("act on every job the view shows whose state allows it, without asking", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(button("Pause all"));
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Paused 2 downloads."),
        );
        expect(sent(server.requests, /\/pause$/)).toEqual([
          "POST /api/jobs/downloading/pause",
          "POST /api/jobs/queued/pause",
        ]);
        // Nothing left to pause: the button waits, still focusable.
        yield* eventually(
          page.expect(button("Pause all")).toHaveAttribute("aria-disabled", "true"),
        );

        yield* page.click(button("Resume all"));
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Resumed 3 downloads."),
        );
        expect(sent(server.requests, /\/resume$/)).toEqual([
          "POST /api/jobs/downloading/resume",
          "POST /api/jobs/paused/resume",
          "POST /api/jobs/queued/resume",
        ]);
      }),
    ));

  test("on Finished there is nothing to resume or pause; the buttons say so", () =>
    play({ jobs: EVERY_STATE, view: "finished" }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(1));
        yield* page.expect(button("Resume all")).toHaveAttribute("aria-disabled", "true");
        yield* page.expect(button("Pause all")).toHaveAttribute("aria-disabled", "true");
        // Clear list still has the finished job to remove.
        yield* page.expect(button("Clear list…")).toHaveAttribute("aria-disabled", false);
        expect(sent(server.requests, /\/(pause|resume)$/)).toEqual([]);
      }),
    ));

  test("act only on what the search shows", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.type(search, "queued");
        yield* page.expect(jobRows).toHaveCount(1);
        yield* page.click(button("Pause all"));
        yield* eventually(page.expect(inRow("queued.zip", Locator.text("Paused"))).toExist());
        expect(sent(server.requests, /\/pause$/)).toEqual(["POST /api/jobs/queued/pause"]);
      }),
    ));
});

describe("Downloads: With selected", () => {
  test("each item acts on only the ticked jobs that allow it, and is disabled when none does", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("done.pdf"));
        yield* page.click(withSelected);
        yield* page.expect(withSelected).toHaveAttribute("aria-expanded", "true");
        // A finished job can't be resumed or paused, only removed.
        yield* page.expect(button("Resume selected")).toBeDisabled();
        yield* page.expect(button("Pause selected")).toBeDisabled();
        yield* page.expect(button("Remove selected…")).toBeDisabled(false);
        yield* page.click(withSelected);

        for (const name of ["ubuntu.iso", "paused.mkv"]) yield* page.click(tick(name));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        yield* eventually(page.expect(inRow("ubuntu.iso", Locator.text("Paused"))).toExist());
        expect(sent(server.requests, /\/pause$/)).toEqual(["POST /api/jobs/downloading/pause"]);

        // Both ticked unfinished jobs are paused now: Resume selected takes both.
        yield* page.click(withSelected);
        yield* page.click(button("Resume selected"));
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Resumed 2 downloads."),
        );
        expect(sent(server.requests, /\/resume$/)).toEqual([
          "POST /api/jobs/downloading/resume",
          "POST /api/jobs/paused/resume",
        ]);
      }),
    ));

  test("Remove selected… asks with the numbers; Keep sends nothing", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        for (const name of ["ubuntu.iso", "queued.zip", "done.pdf"]) yield* page.click(tick(name));
        yield* page.click(withSelected);
        yield* page.click(button("Remove selected…"));
        const dialog = removeDialog("Remove 3 selected downloads?");
        yield* page.expect(dialog).toExist();
        yield* page
          .expect(Locator.attr("data-removal"))
          .toHaveText(
            "3 jobs: 1 finished, 2 unfinished, which will be stopped. Partly downloaded files are deleted.",
          );
        for (const name of ["ubuntu.iso", "queued.zip", "done.pdf"]) {
          yield* page.expect(Locator.inside(dialog, Locator.text(name))).toExist();
        }
        yield* page
          .expect(role("checkbox", { name: "Also delete their files from the server" }))
          .toBeChecked(false);
        yield* page.click(button("Keep downloads"));
        expect(sent(server.requests, /^DELETE/)).toEqual([]);

        yield* page.click(withSelected);
        yield* page.click(button("Remove selected…"));
        yield* page.click(button("Remove 3 downloads"));
        yield* eventually(
          page
            .expect(Locator.attr("data-report", "success"))
            .toHaveText("Removed 3 jobs. Kept: 1, partial files deleted: 2."),
        );
        expect(sent(server.requests, /^DELETE/)).toEqual([
          "DELETE /api/jobs/done?deleteFile=false",
          "DELETE /api/jobs/downloading?deleteFile=false",
          "DELETE /api/jobs/queued?deleteFile=false",
        ]);
        yield* eventually(page.expect(jobRows).toHaveCount(2));
        // The removed ones leave the selection with the list.
        yield* page.expect(withSelected).toBeAbsent();
      }),
    ));

  test("Remove selected… with its box ticked deletes the files of only the finished ones", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        for (const name of ["ubuntu.iso", "done.pdf"]) yield* page.click(tick(name));
        yield* page.click(withSelected);
        yield* page.click(button("Remove selected…"));
        yield* page.expect(removeDialog("Remove 2 selected downloads?")).toExist();
        const deleteFiles = role("checkbox", { name: "Also delete their files from the server" });
        yield* page.expect(deleteFiles).toBeChecked(false);
        yield* page.click(deleteFiles);
        yield* page.click(button("Remove 2 downloads"));
        yield* eventually(page.expect(Locator.attr("data-report", "success")).toExist());
        // The unfinished one is sent without it: should it finish meanwhile, its file stays.
        expect(sent(server.requests, /^DELETE/)).toEqual([
          "DELETE /api/jobs/done?deleteFile=true",
          "DELETE /api/jobs/downloading?deleteFile=false",
        ]);
        yield* eventually(page.expect(jobRows).toHaveCount(3));
      }),
    ));

  test("a ticked row out of view is left alone", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.type(search, "queued");
        yield* page.expect(jobRows).toHaveCount(1);
        yield* page.expect(withSelected).toHaveText("With selected (1)");
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        yield* eventually(page.expect(inRow("queued.zip", Locator.text("Paused"))).toExist());
        expect(server.requests).not.toContain("POST /api/jobs/downloading/pause");
      }),
    ));
});

describe("Downloads: Clear list", () => {
  test("states the numbers, deletes files only when ticked, and reports each kind", () =>
    play(
      {
        jobs: [
          ...EVERY_STATE,
          job({ id: "gone", fileName: "gone.pdf", state: "done", sizeBytes: 9, doneBytes: 9 }),
        ],
        missingFiles: ["gone"],
      },
      (server, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(6));
          yield* page.click(button("Clear list…"));
          yield* page.expect(removeDialog("Clear the list?")).toExist();
          yield* page
            .expect(Locator.attr("data-removal"))
            .toHaveText(
              "6 jobs: 2 finished, 4 unfinished, which will be stopped. Partly downloaded files are deleted.",
            );
          const deleteFiles = role("checkbox", { name: "Also delete their files from the server" });
          yield* page.expect(deleteFiles).toBeChecked(false);
          yield* page
            .expect(Locator.text("Only the 2 finished jobs have files to delete."))
            .toExist();
          yield* page.click(deleteFiles);
          yield* page.click(button("Clear list"));
          yield* eventually(
            page
              .expect(Locator.attr("data-report", "success"))
              .toHaveText(
                "Removed 6 jobs. Files deleted: 1, already missing: 1, partial files deleted: 4.",
              ),
          );
          // Only the jobs finished when asked are sent with deleteFile=true.
          expect(sent(server.requests, /^DELETE/)).toEqual([
            "DELETE /api/jobs/done?deleteFile=true",
            "DELETE /api/jobs/downloading?deleteFile=false",
            "DELETE /api/jobs/failed?deleteFile=false",
            "DELETE /api/jobs/gone?deleteFile=true",
            "DELETE /api/jobs/paused?deleteFile=false",
            "DELETE /api/jobs/queued?deleteFile=false",
          ]);
          yield* eventually(page.expect(Locator.text("No downloads yet.")).toExist());
        }),
    ));

  test("on Finished it clears only the finished ones", () =>
    play({ jobs: EVERY_STATE, view: "finished" }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(1));
        yield* page.click(button("Clear list…"));
        yield* page.expect(Locator.attr("data-removal")).toHaveText("1 finished job.");
        yield* page.click(button("Clear list"));
        yield* eventually(
          page.expect(Locator.attr("data-report")).toHaveText("Removed 1 job. Kept: 1."),
        );
        expect(sent(server.requests, /^DELETE/)).toEqual([
          "DELETE /api/jobs/done?deleteFile=false",
        ]);
      }),
    ));
});
