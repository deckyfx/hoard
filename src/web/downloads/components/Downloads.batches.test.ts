/** The downloads page: bulk actions in flight: each target's answer, the deadline and the report. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { DownloadsNoDeps, restoreDownloads, withResult } from "./Downloads.ts";
import type { Model } from "./model.ts";
import {
  button,
  jobRows,
  menuItem,
  more,
  play,
  role,
  row,
  textOfNode,
  tick,
  tickAll,
  withSelected,
} from "../testing.ts";

describe("Downloads: each target of a bulk action answers for itself", () => {
  test("a mixed removal says which were refused and which got no answer; they stay ticked", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        server.state.refuse.set("/api/jobs/queued", {
          error: "FileRefused",
          detail: "That file is not a regular file",
        });
        server.state.drop.add("/api/jobs/paused");
        yield* page.click(tickAll);
        yield* page.click(withSelected);
        yield* page.click(button("Remove selected…"));
        yield* page.click(button("Remove 5 downloads"));
        const report = Locator.attr("data-report");
        yield* eventually(
          page
            .expect(report)
            .toHaveText(
              "Removed 3 of 5. Kept: 1, partial files deleted: 2. Not removed: queued.zip (refused: That file is not a regular file. The download stays in the list), paused.mkv (no answer: it may or may not have been removed).",
            ),
        );
        yield* page.expect(report).toHaveAttribute("data-report", "partial");
        yield* page.expect(tick("queued.zip")).toBeChecked(true);
        yield* page.expect(tick("paused.mkv")).toBeChecked(true);
        server.state.refuse.clear();
        server.state.drop.clear();
      }),
    ));

  test("a single row's removal during a bulk pause reports alone; the batch still reports", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        for (const id of ["downloading", "queued"]) {
          server.state.slow.set(`/api/jobs/${id}/pause`, 800);
        }
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        yield* page.expect(Locator.attr("data-pending")).toExist();

        // A second bulk action waits: the top bar's buttons are disabled, and the banner says why.
        yield* page.expect(button("Pause all")).toHaveAttribute("aria-disabled", "true");
        yield* page.expect(button("Clear list…")).toHaveAttribute("aria-disabled", "true");
        yield* page.click(withSelected);
        yield* page.expect(button("Remove selected…")).toBeDisabled();
        yield* page.click(withSelected);
        yield* page
          .expect(Locator.attr("data-pending"))
          .toHaveText("Waiting for 2 answers; the next bulk action can start after.");

        // Meanwhile a single row's removal goes through and reports on its own.
        yield* page.click(more("paused.mkv"));
        yield* page.click(menuItem("paused.mkv", "Remove…"));
        yield* page.click(button("Remove download"));
        yield* eventually(page.expect(row("paused.mkv")).toBeAbsent());
        yield* page
          .expect(Locator.attr("data-report", "success"))
          .toHaveText("Removed paused.mkv and its partly downloaded file.");
        yield* page.expect(Locator.attr("data-pending")).toExist();

        // The batch's own answers still make its report.
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Paused 2 downloads."),
        );
        yield* page.expect(Locator.attr("data-pending")).toBeAbsent();
        server.state.slow.clear();
      }),
    ));

  test("a single row's removal of a batch target doesn't fill its slot; the pause reply does", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        for (const id of ["downloading", "queued"]) {
          server.state.slow.set(`/api/jobs/${id}/pause`, 900);
        }
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        // Remove ubuntu.iso alone, while its pause is still on its way.
        yield* page.click(more("ubuntu.iso"));
        yield* page.click(menuItem("ubuntu.iso", "Remove…"));
        yield* page.click(button("Remove download"));
        yield* eventually(page.expect(row("ubuntu.iso")).toBeAbsent());
        yield* page
          .expect(Locator.attr("data-pending"))
          .toHaveText("Waiting for 2 answers; the next bulk action can start after.");
        // Both requests for ubuntu.iso run: one group key never cuts another (`concurrent`).
        expect(server.requests).toContain("DELETE /api/jobs/downloading?deleteFile=false");
        // The pause, reaching a removed job, is refused, and the report says so.
        yield* eventually(
          page
            .expect(Locator.attr("data-report"))
            .toHaveText(
              "Paused 1 of 2. Not paused: ubuntu.iso (refused: That download is gone from the server).",
            ),
        );
        expect(server.requests).toContain("POST /api/jobs/downloading/pause");
        server.state.slow.clear();
      }),
    ));

  test("a single row's refusal after its job answered in a batch still shows", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        server.state.slow.set("/api/jobs/queued/pause", 900);
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        yield* eventually(page.expect(button("Resume ubuntu.iso")).toExist());
        server.state.refuse.set("/api/jobs/downloading/resume", {
          error: "InvalidJobState",
          detail: "Job downloading is done",
        });
        yield* page.click(button("Resume ubuntu.iso"));
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText("Job downloading is done. The list shows its state now."),
        );
        server.state.slow.clear();
        server.state.refuse.clear();
      }),
    ));

  test("each failure is classed by its status: refused, incomplete, or no answer", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        server.state.refuse.set("/api/jobs/downloading", {
          error: "FileRefused",
          detail: "That file is outside the download folder",
        });
        server.state.fail.set("/api/jobs/queued", 500);
        server.state.drop.add("/api/jobs/paused");
        for (const name of ["ubuntu.iso", "queued.zip", "paused.mkv"])
          yield* page.click(tick(name));
        yield* page.click(withSelected);
        yield* page.click(button("Remove selected…"));
        yield* page.click(button("Remove 3 downloads"));
        yield* eventually(
          page
            .expect(Locator.attr("data-report", "failure"))
            .toHaveText(
              "Removed 0 of 3. Not removed: ubuntu.iso (refused: That file is outside the download folder. The download stays in the list), queued.zip (failed or incomplete: it may be partly done; check the list), paused.mkv (no answer: it may or may not have been removed).",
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
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        const live = Locator.className("live-region");
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        yield* eventually(page.expect(live).toHaveText("Paused 2 downloads."));
        server.state.slow.set("/api/jobs/downloading/resume", 600);
        server.state.slow.set("/api/jobs/queued/resume", 600);
        yield* page.click(withSelected);
        yield* page.click(button("Resume selected"));
        yield* page.expect(live).toHaveText("");
        yield* eventually(page.expect(live).toHaveText("Resumed 2 downloads."));
        server.state.slow.clear();
      }),
    ));

  test("a batch past its deadline reports its silent targets as no answer, and opens the gate", () =>
    play({ jobs: EVERY_STATE, batchDeadline: 400 }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        server.state.slow.set("/api/jobs/queued/pause", 1500);
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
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
        yield* page.expect(button("Clear list…")).toHaveAttribute("aria-disabled", false);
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
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        server.state.slow.set("/api/jobs/queued/pause", 1500);
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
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
          yield* page.click(withSelected);
          yield* page.click(button("Pause selected"));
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
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("ubuntu.iso"));
        yield* page.click(tick("queued.zip"));
        yield* page.click(withSelected);
        yield* page.click(button("Pause selected"));
        yield* eventually(
          page.expect(Locator.attr("data-report", "success")).toHaveText("Paused 2 downloads."),
        );
      }),
    ));

  test("a single row's failure keeps its own banner", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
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

/** A model as the page starts, with what a test changes. */
const model = (fields: Partial<Model> = {}): Model => ({
  addOpen: false,
  categorizing: null,
  detailsOf: null,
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
  dragging: null,
  pressCount: 0,
  ...fields,
});

const pending = {
  id: 2,
  action: "pause" as const,
  deleteFileIds: [],
  targets: [
    { id: "a", name: "a.iso" },
    { id: "b", name: "b.iso" },
  ],
  results: [],
};

describe("Downloads: replies and their batch", () => {
  test("a late reply from a batch already reported is ignored", () => {
    const now = model({ batch: pending, batchCount: 2 });
    const answer = { id: "a", outcome: "done", reason: "", file: null } as const;
    expect(withResult(now, 1, answer)).toBe(now);
    expect(withResult(now, 2, answer).batch?.results).toEqual([answer]);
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
