/** The downloads page: the details of one download, and its log. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { Jobs } from "../../../server/ports/Jobs.ts";
import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { button, inRow, menuItem, more, play, role, row } from "../testing.ts";
import { mediaWords, sizeWords } from "../views/DetailsDialog.ts";

const dialog = role("dialog", { name: "Download details" });
const inDialog = (locator: Locator.Locator) => Locator.inside(dialog, locator);
const says = (text: string) => inDialog(Locator.text(text, { exact: false }));

describe("Downloads: details", () => {
  test("open from the menu, with the facts and the log, which is asked for only then", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("failed.bin")).toExist());
        yield* page.expect(dialog).toBeAbsent();
        expect(server.requests.some((one) => one.endsWith("/log"))).toBe(false);
        yield* page.click(more("failed.bin"));
        yield* page.click(menuItem("failed.bin", "Details…"));
        yield* page.expect(dialog).toExist();
        yield* page.expect(says("https://files.example.com/failed.iso")).toExist();
        yield* page.expect(says("aria2, for direct links")).toExist();
        yield* eventually(page.expect(says("Added to the queue")).toExist());
        yield* page
          .expect(inDialog(role("list", { name: "Log, newest first" })))
          .toHaveText(/Error: The server answered 404/);
        expect(server.requests).toContain("GET /api/jobs/failed/log");
        yield* page.click(inDialog(button("Done")));
        yield* page.expect(dialog).toBeAbsent();
      }),
    ));

  test("open from the name, and say so when the download is gone", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(inRow("done.pdf", button("done.pdf")));
        yield* page.expect(says("2.0 KiB")).toExist();
        yield* Effect.promise(() =>
          server.runtime.runPromise(Jobs.use((jobs) => jobs.remove("done", { deleteFile: false }))),
        );
        yield* eventually(page.expect(says("no longer in the list")).toExist());
      }),
    ));

  test("a log that can't be read says why, and the facts stay", () =>
    play(
      {
        jobs: EVERY_STATE,
        prepare: async (server) => void server.state.fail.set("/api/jobs/done/log", 500),
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(row("done.pdf")).toExist());
          yield* page.click(inRow("done.pdf", button("done.pdf")));
          yield* eventually(page.expect(says("The server hit an unexpected error")).toExist());
          yield* page.expect(says("2.0 KiB")).toExist();
        }),
    ));

  test(
    "a refresh that fails says so beside the entries it had, until one succeeds",
    () =>
      play({ jobs: EVERY_STATE }, (server, page) =>
        Effect.gen(function* () {
          const problem = says("The server hit an unexpected error");
          yield* eventually(page.expect(row("done.pdf")).toExist());
          yield* page.click(inRow("done.pdf", button("done.pdf")));
          yield* eventually(page.expect(says("Added to the queue")).toExist());
          yield* page.expect(problem).toBeAbsent();
          server.state.fail.set("/api/jobs/done/log", 500);
          yield* eventually(page.expect(problem).toExist());
          yield* page.expect(says("Added to the queue")).toExist();
          server.state.fail.delete("/api/jobs/done/log");
          yield* eventually(page.expect(problem).toBeAbsent());
        }),
      ),
    15_000,
  );

  test("never shows the log of the download opened before", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(inRow("done.pdf", button("done.pdf")));
        yield* eventually(page.expect(says("Added to the queue")).toExist());
        yield* page.click(inDialog(button("Done")));
        server.state.slow.set("/api/jobs/failed/log", 500);
        yield* page.click(inRow("failed.bin", button("failed.bin")));
        yield* page.expect(says("Loading the log")).toExist();
        yield* page.expect(says("Added to the queue")).toBeAbsent();
        yield* eventually(page.expect(says("Added to the queue")).toExist());
      }),
    ));

  test("on a phone the name is no button, as a card is held to select it; the menu has Details", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.expect(inRow("done.pdf", button("done.pdf"))).toBeAbsent();
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Details…"));
        yield* page.expect(dialog).toExist();
      }),
    ));
});

test("what a job takes, and how much has arrived, in words", () => {
  expect(mediaWords({ kind: "audio", maxHeight: null })).toBe("Sound only");
  expect(mediaWords({ kind: "video", maxHeight: null })).toBe("Best video");
  expect(
    mediaWords({
      kind: "video",
      maxHeight: 1080,
      subtitles: [
        { lang: "en", auto: false },
        { lang: "ja", auto: true },
      ],
    }),
  ).toBe("Video up to 1080p, subtitles en, ja (automatic)");
  expect(sizeWords(job({ id: "a" }))).toBe("Unknown");
  expect(sizeWords(job({ id: "a", doneBytes: 1024 }))).toBe("1.0 KiB so far");
  expect(sizeWords(job({ id: "a", sizeBytes: 4096, doneBytes: 1024 }))).toBe(
    "1.0 KiB of 4.0 KiB (25%)",
  );
  expect(sizeWords(job({ id: "a", state: "done", sizeBytes: 4096, doneBytes: 4096 }))).toBe(
    "4.0 KiB",
  );
});
