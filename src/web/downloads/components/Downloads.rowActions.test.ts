/** The downloads page: a row's own actions: its menu, pause, resume, cancel and copy. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually } from "../../testing.ts";
import { button, inRow, menuItem, more, play, role } from "../testing.ts";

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
