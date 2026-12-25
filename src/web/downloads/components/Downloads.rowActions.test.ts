/** The downloads page: a row's own actions: its menu, pause, resume, remove and copy. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { button, inRow, menuItem, more, play, role, row } from "../testing.ts";

/** The question before a removal. */
const removeDialog = role("dialog", { name: "Remove this download?" });

describe("Downloads: row actions", () => {
  test("offer only what each state allows", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(button("Pause ubuntu.iso")).toExist());
        yield* page.expect(button("Pause queued.zip")).toExist();
        yield* page.expect(button("Resume paused.mkv")).toExist();
        yield* page.expect(button("Pause paused.mkv")).toBeAbsent();
        for (const name of ["done.pdf", "failed.bin"]) {
          yield* page
            .expect(inRow(name, role("button", { name: /^(Pause|Resume) / })))
            .toBeAbsent();
          yield* page.click(more(name));
          yield* page.expect(menuItem(name, "Copy link")).toExist();
          // Any job can be removed.
          yield* page.expect(menuItem(name, "Remove…")).toExist();
          for (const item of ["Pause", "Resume", "Cancel"]) {
            yield* page.expect(menuItem(name, item)).toBeAbsent();
          }
          yield* page.click(more(name));
        }
        yield* page.click(more("paused.mkv"));
        yield* page.expect(menuItem("paused.mkv", "Resume")).toExist();
        yield* page.expect(menuItem("paused.mkv", "Pause")).toBeAbsent();
        yield* page.expect(menuItem("paused.mkv", "Remove…")).toExist();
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

  test("removing an unfinished job asks first, with no checkbox; Keep changes nothing", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "Remove this download?" });
        yield* eventually(page.expect(more("queued.zip")).toExist());
        yield* page.click(more("queued.zip"));
        yield* page.click(menuItem("queued.zip", "Remove…"));
        yield* page.expect(dialog).toExist();
        yield* page
          .expect(Locator.inside(dialog, Locator.text("queued.zip is stopped", { exact: false })))
          .toExist();
        yield* page.expect(Locator.inside(dialog, role("checkbox"))).toBeAbsent();
        yield* page.click(button("Keep download"));
        yield* page.expect(dialog).toBeAbsent();
        expect(server.requests.filter((r) => r.startsWith("DELETE"))).toEqual([]);

        yield* page.click(more("queued.zip"));
        yield* page.click(menuItem("queued.zip", "Remove…"));
        yield* page.click(button("Remove download"));
        yield* eventually(page.expect(row("queued.zip")).toBeAbsent());
        expect(server.requests).toContain("DELETE /api/jobs/queued?deleteFile=false");
        yield* page
          .expect(Locator.attr("data-report", "success"))
          .toHaveText("Removed queued.zip and its partly downloaded file.");
      }),
    ));

  test("removing a finished job keeps its file unless the box is ticked, and says which", () =>
    play(
      {
        jobs: [
          ...EVERY_STATE,
          job({ id: "old", fileName: "old.pdf", state: "done", sizeBytes: 10, doneBytes: 10 }),
        ],
      },
      (server, page) =>
        Effect.gen(function* () {
          const deleteFile = role("checkbox", { name: "Also delete the file from the server" });
          yield* eventually(page.expect(more("done.pdf")).toExist());
          yield* page.click(more("done.pdf"));
          yield* page.click(menuItem("done.pdf", "Remove…"));
          yield* page
            .expect(Locator.inside(removeDialog, Locator.text("done.pdf leaves the list.")))
            .toExist();
          // Unticked: leaving the list never deletes a file by accident.
          yield* page.expect(deleteFile).toBeChecked(false);
          yield* page.click(button("Remove download"));
          yield* eventually(page.expect(row("done.pdf")).toBeAbsent());
          expect(server.requests).toContain("DELETE /api/jobs/done?deleteFile=false");
          yield* page
            .expect(Locator.attr("data-report"))
            .toHaveText("Removed done.pdf from the list. Its file stays on the server.");

          yield* page.click(more("old.pdf"));
          yield* page.click(menuItem("old.pdf", "Remove…"));
          // A new question starts unticked again.
          yield* page.expect(deleteFile).toBeChecked(false);
          yield* page.click(deleteFile);
          yield* page.click(button("Remove download"));
          yield* eventually(page.expect(row("old.pdf")).toBeAbsent());
          expect(server.requests).toContain("DELETE /api/jobs/old?deleteFile=true");
          yield* page
            .expect(Locator.attr("data-report"))
            .toHaveText("Removed old.pdf and deleted its file from the server.");
        }),
    ));

  test("a file that is gone already is not an error: the job goes, and the report says so", () =>
    play({ jobs: EVERY_STATE, missingFiles: ["done"] }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(more("done.pdf")).toExist());
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Remove…"));
        yield* page.click(role("checkbox", { name: "Also delete the file from the server" }));
        yield* page.click(button("Remove download"));
        yield* eventually(page.expect(row("done.pdf")).toBeAbsent());
        yield* page
          .expect(Locator.attr("data-report", "success"))
          .toHaveText("Removed done.pdf. Its file was already gone from the server.");
      }),
    ));

  test("a file Hoard may not delete keeps the job, and says why", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        server.state.refuse.set("/api/jobs/done", {
          error: "FileRefused",
          detail: "That file is not a regular file",
        });
        yield* eventually(page.expect(more("done.pdf")).toExist());
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Remove…"));
        yield* page.click(button("Remove download"));
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText("That file is not a regular file. The download stays in the list."),
        );
        yield* page.expect(row("done.pdf")).toExist();
        server.state.refuse.clear();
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

describe("Downloads: the category of a download", () => {
  const dialog = role("dialog", { name: "Category" });
  const choice = (name: string | RegExp) => role("radio", { name });

  test("is picked in a dialog, saved, and says where the file went", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(
          page.expect(inRow("done.pdf", role("img", { name: "Documents" }))).toExist(),
        );
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Category…"));
        yield* page.expect(dialog).toExist();
        yield* page.expect(choice("Documents")).toBeChecked();
        yield* page.click(choice("Images"));
        expect(server.requests).not.toContain("POST /api/jobs/done/category");
        yield* page.click(Locator.inside(dialog, button("Save")));
        yield* page.expect(dialog).toBeAbsent();
        yield* eventually(
          page.expect(inRow("done.pdf", role("img", { name: "Images" }))).toExist(),
        );
        yield* page
          .expect(Locator.text("Put done.pdf in Images. Its file is in the folder Images now."))
          .toExist();
      }),
    ));

  test("without the list of categories it says so, and nothing can be saved", () =>
    play(
      {
        jobs: EVERY_STATE,
        prepare: async (server) => void server.state.fail.set("/api/categories", 500),
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(row("done.pdf")).toExist());
          yield* page.click(more("done.pdf"));
          yield* page.click(menuItem("done.pdf", "Category…"));
          yield* eventually(page.expect(Locator.inside(dialog, role("status"))).toHaveText(/\S/));
          yield* page.expect(Locator.inside(dialog, button("Save"))).toBeDisabled();
        }),
    ));

  test("Cancel changes nothing, and a file that can't go along keeps its category, with the reason", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        const open = Effect.gen(function* () {
          yield* page.click(more("done.pdf"));
          yield* page.click(menuItem("done.pdf", "Category…"));
          yield* page.click(choice("Music"));
        });
        yield* eventually(page.expect(choice("Music")).toBeAbsent());
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* open;
        yield* page.click(Locator.inside(dialog, button("Cancel")));
        expect(server.requests).not.toContain("POST /api/jobs/done/category");

        server.state.refuse.set("/api/jobs/done/category", {
          error: "FileRefused",
          detail: "Could not move the file to the folder Music",
        });
        yield* open;
        yield* page.click(Locator.inside(dialog, button("Save")));
        yield* eventually(
          page
            .expect(role("alert"))
            .toHaveText(
              "Could not move the file to the folder Music. The download keeps its category.",
            ),
        );
        yield* page.expect(inRow("done.pdf", role("img", { name: "Documents" }))).toExist();
      }),
    ));
});
