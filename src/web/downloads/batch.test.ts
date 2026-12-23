import { describe, expect, test } from "bun:test";

import { job } from "../testing.ts";
import {
  batchReport,
  confirmedBatch,
  expireBatch,
  expireNow,
  planBulk,
  recordResult,
  startBatch,
} from "./batch.ts";
import { INITIAL } from "./components/model.ts";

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
      failures: [],
    });
  });

  test("mixed: how many, then each one that didn't, refused or unconfirmed", () => {
    expect(
      batchReport("cancel", targets, [done("0"), refused("1", "Job 1 is done."), unconfirmed("2")]),
    ).toEqual({
      tone: "partial",
      text: "Cancelled 1 of 3. Not cancelled: b.iso (refused: Job 1 is done), c.iso (no answer: it may or may not have been cancelled).",
      failures: [
        { name: "b.iso", detail: "refused: Job 1 is done" },
        { name: "c.iso", detail: "no answer: it may or may not have been cancelled" },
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

describe("recordResult", () => {
  test("keeps the first answer per target and ignores strangers", () => {
    const batch = { id: 1, action: "cancel" as const, targets, results: [] };
    const once = recordResult(batch, done("0"));
    expect(recordResult(once, refused("0", "late")).results).toEqual([done("0")]);
    expect(recordResult(once, done("9")).results).toEqual([done("0")]);
  });
});

describe("expireBatch", () => {
  test("records every silent target as no answer, and keeps the answers that came", () => {
    const batch = { id: 1, action: "pause" as const, targets, results: [done("1")] };
    expect(expireBatch(batch).results).toEqual([
      done("1"),
      { id: "0", outcome: "unconfirmed", reason: "" },
      { id: "2", outcome: "unconfirmed", reason: "" },
    ]);
  });
});

describe("the full list of failures", () => {
  test("keeps every failed target, though the text names five", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ id: `${index}`, name: `f${index}` }));
    const report = batchReport(
      "cancel",
      many,
      many.map((t, index) => (index % 2 === 0 ? refused(t.id, "Gone") : unconfirmed(t.id))),
    );
    expect(report.failures).toHaveLength(8);
    expect(report.failures.map((failure) => failure.name)).toEqual(many.map((t) => t.name));
    expect(report.failures[7]).toEqual({
      name: "f7",
      detail: "no answer: it may or may not have been cancelled",
    });
    expect(report.text.endsWith(", and 3 more.")).toBe(true);
  });
});

describe("starting a bulk action", () => {
  const ticked = [
    job({ id: "run", fileName: "run.iso", state: "downloading" }),
    job({ id: "wait", fileName: "wait.iso", state: "paused" }),
    job({ id: "end", fileName: "end.iso", state: "done" }),
  ];

  test("pause runs at once on the ticked jobs that allow it, as a new batch", () => {
    const plan = planBulk({ ...INITIAL, batchCount: 4, announcement: "old" }, ticked, "pause");
    expect(plan._tag).toBe("Run");
    if (plan._tag !== "Run") return;
    expect(plan.model.batch).toEqual({
      id: 5,
      action: "pause",
      targets: [{ id: "run", name: "run.iso" }],
      results: [],
    });
    expect(plan.model.batchCount).toBe(5);
    // Emptied, so the next report is said even with the same words.
    expect(plan.model.announcement).toBe("");
  });

  test("cancel asks first, naming its targets", () => {
    expect(planBulk(INITIAL, ticked, "cancel")).toEqual({
      _tag: "Confirm",
      confirming: { ids: ["run", "wait"], names: ["run.iso", "wait.iso"], bulk: true },
    });
  });

  test("nothing it applies to, or a batch still waiting, does nothing", () => {
    expect(planBulk(INITIAL, [ticked[2]!], "pause")._tag).toBe("Ignore");
    const busy = startBatch(INITIAL, "resume", [{ id: "x", name: "x" }]);
    expect(planBulk(busy, ticked, "pause")._tag).toBe("Ignore");
  });

  test("a confirmed cancel becomes a batch, unless another still waits", () => {
    const confirming = { ids: ["a", "b"], names: ["a.iso"], bulk: true };
    const next = confirmedBatch({ ...INITIAL, confirming }, confirming);
    expect(next?.confirming).toBeNull();
    expect(next?.batch.targets).toEqual([
      { id: "a", name: "a.iso" },
      // A missing name falls back to the id.
      { id: "b", name: "b" },
    ]);
    const busy = startBatch(INITIAL, "pause", [{ id: "x", name: "x" }]);
    expect(confirmedBatch(busy, confirming)).toBeNull();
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
