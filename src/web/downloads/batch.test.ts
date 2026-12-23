import { describe, expect, test } from "bun:test";

import type { RemovedFile } from "../../domain/Job.ts";
import { job } from "../testing.ts";
import {
  askRemoval,
  batchReport,
  confirmedBatch,
  expireBatch,
  expireNow,
  fileSummary,
  planRun,
  recordResult,
  removalText,
  startBatch,
  withRemoved,
} from "./batch.ts";
import { batchRequests } from "./commands.ts";
import { INITIAL } from "./components/model.ts";

const targets = ["a.iso", "b.iso", "c.iso"].map((name, index) => ({ id: `${index}`, name }));
const done = (id: string, file: RemovedFile | null = null) => ({
  id,
  outcome: "done" as const,
  reason: "",
  file,
});
const refused = (id: string, reason: string) => ({
  id,
  outcome: "refused" as const,
  reason,
  file: null,
});
const unconfirmed = (id: string) => ({
  id,
  outcome: "unconfirmed" as const,
  reason: "x",
  file: null,
});

describe("batchReport", () => {
  test("all done: a short status", () => {
    expect(
      batchReport(
        "pause",
        targets,
        targets.map((t) => done(t.id)),
      ),
    ).toEqual({
      tone: "success",
      text: "Paused 3 downloads.",
      failures: [],
    });
  });

  test("a removal counts jobs, then what happened to their files, from the answers", () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `${index}`, name: `f${index}` }));
    const files: ReadonlyArray<RemovedFile> = [
      ...Array<RemovedFile>(7).fill("deleted"),
      "missing",
      "missing",
      "kept",
      "kept",
      "kept",
    ];
    expect(
      batchReport(
        "remove",
        many,
        many.map((t, index) => done(t.id, files[index] ?? null)),
      ).text,
    ).toBe("Removed 12 jobs. Files deleted: 7, already missing: 2, kept: 3.");
  });

  test("a partial removal says what the removed ones did to their files, then the rest", () => {
    expect(
      batchReport("remove", targets, [
        done("0", "partial-deleted"),
        refused("1", "That file is outside the download folder."),
        unconfirmed("2"),
      ]),
    ).toEqual({
      tone: "partial",
      text: "Removed 1 of 3. Partial files deleted: 1. Not removed: b.iso (refused: That file is outside the download folder), c.iso (no answer: it may or may not have been removed).",
      failures: [
        { name: "b.iso", detail: "refused: That file is outside the download folder" },
        { name: "c.iso", detail: "no answer: it may or may not have been removed" },
      ],
    });
  });

  test("all refused: a failure, every name", () => {
    const report = batchReport(
      "pause",
      targets,
      targets.map((t) => refused(t.id, "Gone")),
    );
    expect(report.tone).toBe("failure");
    expect(report.text).toBe(
      "Paused 0 of 3. Not paused: a.iso (refused: Gone), b.iso (refused: Gone), c.iso (refused: Gone).",
    );
  });

  test("lists five names, then how many more", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ id: `${index}`, name: `f${index}` }));
    const report = batchReport(
      "resume",
      many,
      many.map((t) => unconfirmed(t.id)),
    );
    expect(report.text).toBe(
      `Resumed 0 of 8. Not resumed: ${["f0", "f1", "f2", "f3", "f4"]
        .map((name) => `${name} (no answer: it may or may not have been resumed)`)
        .join(", ")}, and 3 more.`,
    );
  });
});

describe("the files of a removal", () => {
  test("counts each kind the server answered, in a fixed order, and nothing when none", () => {
    expect(fileSummary([done("0", "kept"), done("1", "deleted"), done("2", "kept")])).toBe(
      "Files deleted: 1, kept: 2.",
    );
    expect(fileSummary([done("0", "missing")])).toBe("Already missing: 1.");
    expect(fileSummary([done("0")])).toBe("");
  });

  test("one row's removal says what happened to its file", () => {
    expect(removalText("a.iso", "deleted")).toBe(
      "Removed a.iso and deleted its file from the server.",
    );
    expect(removalText("a.iso", "missing")).toBe(
      "Removed a.iso. Its file was already gone from the server.",
    );
    expect(removalText("a.iso", "kept")).toBe(
      "Removed a.iso from the list. Its file stays on the server.",
    );
    expect(removalText("a.iso", "partial-deleted")).toBe(
      "Removed a.iso and its partly downloaded file.",
    );
    const next = withRemoved(INITIAL, "a.iso", "kept");
    expect(next.report).toEqual({
      tone: "success",
      text: "Removed a.iso from the list. Its file stays on the server.",
      failures: [],
    });
    expect(next.announcement).toBe(next.report?.text ?? "missing");
  });
});

describe("recordResult", () => {
  test("keeps the first answer per target and ignores strangers", () => {
    const batch = { id: 1, action: "remove" as const, deleteFileIds: [], targets, results: [] };
    const once = recordResult(batch, done("0"));
    expect(recordResult(once, refused("0", "late")).results).toEqual([done("0")]);
    expect(recordResult(once, done("9")).results).toEqual([done("0")]);
  });
});

describe("expireBatch", () => {
  test("records every silent target as no answer, and keeps the answers that came", () => {
    const batch = {
      id: 1,
      action: "pause" as const,
      deleteFileIds: [],
      targets,
      results: [done("1")],
    };
    expect(expireBatch(batch).results).toEqual([
      done("1"),
      { id: "0", outcome: "unconfirmed", reason: "", file: null },
      { id: "2", outcome: "unconfirmed", reason: "", file: null },
    ]);
  });
});

describe("the full list of failures", () => {
  test("keeps every failed target, though the text names five", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ id: `${index}`, name: `f${index}` }));
    const report = batchReport(
      "remove",
      many,
      many.map((t, index) => (index % 2 === 0 ? refused(t.id, "Gone") : unconfirmed(t.id))),
    );
    expect(report.failures).toHaveLength(8);
    expect(report.failures.map((failure) => failure.name)).toEqual(many.map((t) => t.name));
    expect(report.failures[7]).toEqual({
      name: "f7",
      detail: "no answer: it may or may not have been removed",
    });
    expect(report.text.endsWith(", and 3 more.")).toBe(true);
  });
});

describe("starting a bulk action", () => {
  const jobs = [
    job({ id: "run", fileName: "run.iso", state: "downloading" }),
    job({ id: "wait", fileName: "wait.iso", state: "paused" }),
    job({ id: "end", fileName: "end.iso", state: "done" }),
  ];

  test("pause runs at once on the jobs that allow it, as a new batch", () => {
    const next = planRun({ ...INITIAL, batchCount: 4, announcement: "old" }, jobs, "pause");
    expect(next?.batch).toEqual({
      id: 5,
      action: "pause",
      deleteFileIds: [],
      targets: [{ id: "run", name: "run.iso" }],
      results: [],
    });
    expect(next?.batchCount).toBe(5);
    // Emptied, so the next report is said even with the same words.
    expect(next?.announcement).toBe("");
  });

  test("nothing it applies to, or a batch still waiting, does nothing", () => {
    expect(planRun(INITIAL, [jobs[2]!], "pause")).toBeNull();
    const busy = startBatch(INITIAL, "resume", [{ id: "x", name: "x" }]);
    expect(planRun(busy, jobs, "pause")).toBeNull();
  });

  test("a removal asks first, noting the finished ones, the checkbox unticked", () => {
    expect(askRemoval({ ...INITIAL, actionError: "old" }, jobs, "view").actionError).toBeNull();
    expect(askRemoval(INITIAL, jobs, "view").confirming).toEqual({
      ids: ["run", "wait", "end"],
      names: ["run.iso", "wait.iso", "end.iso"],
      finishedIds: ["end"],
      scope: "view",
      deleteFiles: false,
    });
    expect(askRemoval(INITIAL, [], "selected").confirming).toBeNull();
  });

  test("a bulk removal waits for a batch in flight; a row's own does not", () => {
    const busy = startBatch(INITIAL, "pause", [{ id: "x", name: "x" }]);
    expect(askRemoval(busy, jobs, "selected").confirming).toBeNull();
    expect(askRemoval(busy, [jobs[0]!], "row").confirming?.ids).toEqual(["run"]);
  });

  test("a confirmed removal becomes a batch, deleting files only if asked, of the finished ones", () => {
    const removal = {
      ids: ["a", "b"],
      names: ["a.iso"],
      finishedIds: ["a"],
      scope: "selected" as const,
      deleteFiles: true,
    };
    const next = confirmedBatch({ ...INITIAL, confirming: removal }, removal);
    expect(next?.confirming).toBeNull();
    expect(next?.batch.action).toBe("remove");
    expect(next?.batch.deleteFileIds).toEqual(["a"]);
    expect(next?.batch.targets).toEqual([
      { id: "a", name: "a.iso" },
      // A missing name falls back to the id.
      { id: "b", name: "b" },
    ]);
    expect(
      confirmedBatch(INITIAL, { ...removal, deleteFiles: false })?.batch.deleteFileIds,
    ).toEqual([]);
    const busy = startBatch(INITIAL, "pause", [{ id: "x", name: "x" }]);
    expect(confirmedBatch(busy, removal)).toBeNull();
  });

  test("a job that finishes while the question is open keeps its file", () => {
    const mixed = [
      job({ id: "run", fileName: "run.iso", state: "downloading" }),
      job({ id: "end", fileName: "end.iso", state: "done" }),
    ];
    const asked = askRemoval(INITIAL, mixed, "selected");
    const removal = asked.confirming;
    if (removal === null) throw new Error("no question");
    // "run" finishes now, after the question; the box is ticked and the removal confirmed.
    const next = confirmedBatch(asked, { ...removal, deleteFiles: true });
    if (next === null) throw new Error("no batch");
    expect(batchRequests(next.batch).map(({ args }) => args)).toEqual([
      { id: "run", name: "run.iso", deleteFile: false, batch: 1 },
      { id: "end", name: "end.iso", deleteFile: true, batch: 1 },
    ]);
  });

  test("stopping the wait reports the silent targets as no answer", () => {
    const busy = startBatch(INITIAL, "pause", [{ id: "x", name: "x.iso" }]);
    const reported = expireNow(busy);
    expect(reported.batch).toBeNull();
    expect(reported.report?.tone).toBe("failure");
    expect(reported.announcement).toBe(reported.report?.text ?? "missing");
    expect(expireNow(INITIAL)).toBe(INITIAL);
  });
});

describe("batchRequests", () => {
  test("a removal sends one RemoveJob per target, deleting the file of only those the batch names", () => {
    const requests = batchRequests({
      id: 4,
      action: "remove",
      deleteFileIds: ["1"],
      targets,
      results: [],
    });
    expect(requests.map(({ name, args }) => ({ name, args }))).toEqual(
      targets.map(({ id, name }) => ({
        name: "downloads/RemoveJob",
        args: { id, name, deleteFile: id === "1", batch: 4 },
      })),
    );
  });

  test("pause and resume send one ControlJob per target", () => {
    const requests = batchRequests({
      id: 5,
      action: "pause",
      deleteFileIds: ["0", "1", "2"],
      targets,
      results: [],
    });
    expect(requests.map(({ name, args }) => ({ name, args }))).toEqual(
      targets.map(({ id }) => ({
        name: "downloads/ControlJob",
        args: { id, action: "pause", batch: 5 },
      })),
    );
  });
});
