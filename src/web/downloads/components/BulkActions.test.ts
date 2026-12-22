import { describe, expect, test } from "bun:test";

import { batchReport, recordResult } from "./BulkActions.ts";

const targets = ["a.iso", "b.iso", "c.iso"].map((name, index) => ({ id: `${index}`, name }));
const done = (id: string) => ({ id, outcome: "done" as const, reason: "" });
const refused = (id: string, reason: string) => ({ id, outcome: "refused" as const, reason });
const unconfirmed = (id: string) => ({ id, outcome: "unconfirmed" as const, reason: "x" });

describe("batchReport", () => {
  test("all done: a short status", () => {
    expect(
      batchReport(
        "cancel",
        targets,
        targets.map((t) => done(t.id)),
      ),
    ).toEqual({
      tone: "success",
      text: "Cancelled 3 downloads.",
    });
  });

  test("mixed: how many, then each one that didn't, refused or unconfirmed", () => {
    expect(
      batchReport("cancel", targets, [done("0"), refused("1", "Job 1 is done."), unconfirmed("2")]),
    ).toEqual({
      tone: "partial",
      text: "Cancelled 1 of 3. Not cancelled: b.iso (refused: Job 1 is done), c.iso (no answer: it may or may not have been cancelled).",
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

describe("recordResult", () => {
  test("keeps the first answer per target and ignores strangers", () => {
    const batch = { id: 1, action: "cancel" as const, targets, results: [] };
    const once = recordResult(batch, done("0"));
    expect(recordResult(once, refused("0", "late")).results).toEqual([done("0")]);
    expect(recordResult(once, done("9")).results).toEqual([done("0")]);
  });
});
