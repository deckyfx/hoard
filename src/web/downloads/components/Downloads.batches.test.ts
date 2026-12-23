/** The downloads page: bulk actions in flight: each target's answer, the deadline and the report. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { DownloadsNoDeps, restoreDownloads, withResult } from "./Downloads.ts";
import type { Model } from "./model.ts";
import {
  button,
  inRow,
  inToolbar,
  jobRows,
  menuItem,
  more,
  play,
  role,
  textOfNode,
  tick,
  tickAll,
} from "../testing.ts";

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

/** A model as the page starts, with what a test changes. */
const model = (fields: Partial<Model> = {}): Model => ({
  addOpen: false,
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
