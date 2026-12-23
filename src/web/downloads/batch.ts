/**
 * Bulk actions, apart from drawing them: which ticked jobs an action takes, a
 * batch's start, each reply filling its slot, the deadline, and the report.
 * Pure, so the page's handlers stay one or two lines and the tests need no page.
 */
import type { Job } from "../../domain/Job.ts";
import { jobName } from "../shared/parts.ts";
import type { Batch, BatchReport, Model, Outcome, Target } from "./components/model.ts";
import { allows, type JobAction, plural } from "./list.ts";

/** The ticked jobs `action` applies to. */
export const eligible = (action: JobAction, ticked: ReadonlyArray<Job>): ReadonlyArray<Job> =>
  ticked.filter((job) => allows(action, job.state));

/** How each action reads in a report. */
const VERBS: Readonly<
  Record<JobAction, { readonly done: string; readonly not: string; readonly past: string }>
> = {
  cancel: { done: "Cancelled", not: "Not cancelled", past: "cancelled" },
  pause: { done: "Paused", not: "Not paused", past: "paused" },
  resume: { done: "Resumed", not: "Not resumed", past: "resumed" },
};

/** Names listed in a report before "and N more". */
export const REPORT_NAMES = 5;

/**
 * What a finished bulk action says, each target against its result: how many
 * worked, then the ones that didn't, a refusal with the server's reason told
 * apart from no answer, where the job may or may not have changed.
 */
export const batchReport = (
  action: JobAction,
  targets: ReadonlyArray<typeof Target.Type>,
  results: ReadonlyArray<typeof Outcome.Type>,
): typeof BatchReport.Type => {
  const verb = VERBS[action];
  const outcome = new Map(results.map((result) => [result.id, result]));
  const done = targets.filter((target) => outcome.get(target.id)?.outcome === "done").length;
  if (done === targets.length) {
    return { tone: "success", text: `${verb.done} ${plural(done, "download")}.`, failures: [] };
  }
  const failures = targets.flatMap((target) => {
    const result = outcome.get(target.id);
    if (result === undefined || result.outcome === "done") return [];
    return [
      {
        name: target.name,
        detail:
          result.outcome === "refused"
            ? `refused: ${result.reason.replace(/\.$/, "")}`
            : result.outcome === "incomplete"
              ? "failed or incomplete: it may be partly done; check the list"
              : `no answer: it may or may not have been ${verb.past}`,
      },
    ];
  });
  const shown = failures.slice(0, REPORT_NAMES).map(({ name, detail }) => `${name} (${detail})`);
  const more = failures.length - shown.length;
  return {
    tone: done === 0 ? "failure" : "partial",
    text: `${verb.done} ${done} of ${targets.length}. ${verb.not}: ${shown.join(", ")}${
      more > 0 ? `, and ${more} more` : ""
    }.`,
    failures,
  };
};

/**
 * The batch with every target still silent recorded as no answer: what a
 * deadline, or the operator giving up waiting, makes of it.
 */
export const expireBatch = (batch: typeof Batch.Type): typeof Batch.Type => ({
  ...batch,
  results: [
    ...batch.results,
    ...batch.targets
      .filter((target) => !batch.results.some((result) => result.id === target.id))
      .map((target) => ({ id: target.id, outcome: "unconfirmed" as const, reason: "" })),
  ],
});

/** The batch with one more result; a second result for a target is ignored. */
export const recordResult = (
  batch: typeof Batch.Type,
  result: typeof Outcome.Type,
): typeof Batch.Type =>
  batch.targets.some((target) => target.id === result.id) &&
  !batch.results.some((each) => each.id === result.id)
    ? { ...batch, results: [...batch.results, result] }
    : batch;

/** The model with `batch` reported: the banner shows it and the live region says it. */
const reported = (model: Model, batch: typeof Batch.Type): Model => {
  const report = batchReport(batch.action, batch.targets, batch.results);
  return { ...model, batch: null, report, reportOpen: false, announcement: report.text };
};

/**
 * The model after one result of a bulk action. Once every target has
 * answered, the batch gives way to its report, which the live region says.
 */
export const withResult = (model: Model, batchId: number, result: typeof Outcome.Type): Model => {
  // Only a reply to this batch's own request fills its slot; any other is not its answer.
  if (model.batch === null || model.batch.id !== batchId) return model;
  const batch = recordResult(model.batch, result);
  return batch.results.length < batch.targets.length ? { ...model, batch } : reported(model, batch);
};

/** The model once the bulk action in flight stops waiting: its silent targets count as no answer. */
export const expireNow = (model: Model): Model =>
  model.batch === null ? model : reported(model, expireBatch(model.batch));

/**
 * The model with a new bulk action in flight on `targets`. The live region is
 * emptied, so the next report is announced even with the same words.
 */
export const startBatch = (
  model: Model,
  action: JobAction,
  targets: ReadonlyArray<typeof Target.Type>,
): Model & { readonly batch: typeof Batch.Type } => {
  const id = model.batchCount + 1;
  return {
    ...model,
    actionError: null,
    report: null,
    announcement: "",
    trackingEnded: false,
    batchCount: id,
    batch: { id, action, targets, results: [] },
  };
};

/** What a click on a bulk button comes to. */
export type BulkPlan =
  /** Nothing it applies to, or a bulk action still waits: one at a time. */
  | { readonly _tag: "Ignore" }
  /** A cancel asks first, naming its targets. */
  | { readonly _tag: "Confirm"; readonly confirming: NonNullable<Model["confirming"]> }
  /** Pause or resume runs at once. */
  | { readonly _tag: "Run"; readonly model: ReturnType<typeof startBatch> };

/** What a click on `action` in the bulk toolbar does, given the ticked jobs it can see. */
export const planBulk = (model: Model, ticked: ReadonlyArray<Job>, action: JobAction): BulkPlan => {
  const targets = eligible(action, ticked);
  if (targets.length === 0 || model.batch !== null) return { _tag: "Ignore" };
  if (action === "cancel") {
    return {
      _tag: "Confirm",
      confirming: { ids: targets.map((job) => job.id), names: targets.map(jobName), bulk: true },
    };
  }
  return {
    _tag: "Run",
    model: startBatch(
      model,
      action,
      targets.map((job) => ({ id: job.id, name: jobName(job) })),
    ),
  };
};

/**
 * The confirmed cancel's batch: its targets stay with the action until each
 * has answered. `null` while another bulk action still waits.
 */
export const confirmedBatch = (
  model: Model,
  confirming: NonNullable<Model["confirming"]>,
): ReturnType<typeof startBatch> | null =>
  model.batch !== null
    ? null
    : startBatch(
        { ...model, confirming: null },
        "cancel",
        confirming.ids.map((id, index) => ({ id, name: confirming.names[index] ?? id })),
      );
