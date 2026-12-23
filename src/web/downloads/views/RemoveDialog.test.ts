import { describe, expect, test } from "bun:test";

import type { Removal } from "../components/model.ts";
import { removalSummary, removalWords } from "./RemoveDialog.ts";

const removal = (fields: Partial<Removal>): Removal => ({
  ids: ["a"],
  names: ["a.iso"],
  finishedIds: [],
  scope: "row",
  deleteFiles: false,
  ...fields,
});

describe("removalSummary", () => {
  test("states the numbers: how many, finished, and unfinished which stop", () => {
    expect(removalSummary(12, 9)).toBe("12 jobs: 9 finished, 3 unfinished, which will be stopped.");
    expect(removalSummary(4, 4)).toBe("4 jobs, all finished.");
    expect(removalSummary(3, 0)).toBe("3 jobs, all unfinished, which will be stopped.");
    expect(removalSummary(1, 1)).toBe("1 finished job.");
    expect(removalSummary(1, 0)).toBe("1 unfinished job, which will be stopped.");
  });
});

describe("removalWords", () => {
  test("one unfinished row: it stops, no checkbox", () => {
    expect(removalWords(removal({}))).toEqual({
      title: "Remove this download?",
      text: "a.iso is stopped and leaves the list. Its partly downloaded file is deleted.",
      confirm: "Remove download",
      keep: "Keep download",
      deleteFiles: null,
      deleteHint: null,
      many: false,
    });
  });

  test("one finished row: it leaves the list, and the checkbox offers its file", () => {
    const words = removalWords(removal({ finishedIds: ["a"] }));
    expect(words.text).toBe("a.iso leaves the list.");
    expect(words.deleteFiles).toBe("Also delete the file from the server");
  });

  test("Clear list counts, offers their files, and says which have one", () => {
    const words = removalWords(
      removal({
        ids: ["a", "b", "c"],
        names: ["a", "b", "c"],
        finishedIds: ["a", "b"],
        scope: "view",
      }),
    );
    expect(words).toEqual({
      title: "Clear the list?",
      text: "3 jobs: 2 finished, 1 unfinished, which will be stopped. Partly downloaded files are deleted.",
      confirm: "Clear list",
      keep: "Keep downloads",
      deleteFiles: "Also delete their files from the server",
      deleteHint: "Only the 2 finished jobs have files to delete.",
      many: true,
    });
  });

  test("Remove selected names how many; no checkbox when none is finished", () => {
    const words = removalWords(
      removal({ ids: ["a", "b"], names: ["a", "b"], finishedIds: [], scope: "selected" }),
    );
    expect(words.title).toBe("Remove 2 selected downloads?");
    expect(words.confirm).toBe("Remove 2 downloads");
    expect(words.deleteFiles).toBeNull();
  });
});
