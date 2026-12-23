/**
 * Bulk actions, apart from drawing them: which jobs an action takes, the
 * question before a removal, a batch's start, each reply filling its slot, the
 * deadline, and the report. Pure, so the page's handlers stay one or two lines
 * and the tests need no page.
 */
import type { Job, RemovedFile } from "../../domain/Job.ts";
import { jobName } from "../shared/parts.ts";
import type { Batch, BatchReport, Model, Outcome, Removal, Target } from "./components/model.ts";
import { allows, type JobAction, plural } from "./list.ts";

/** The jobs `action` applies to, of those given. */
export const eligible = (action: JobAction, jobs: ReadonlyArray<Job>): ReadonlyArray<Job> =>
  jobs.filter((job) => allows(action, job.state));

/** How each action reads in a report, and what it counts. */
const VERBS: Readonly<
  Record<
    JobAction,
    {
      readonly done: string;
      readonly not: string;
      readonly past: string;
      readonly noun: string;
    }
  >
> = {
  remove: { done: "Removed", not: "Not removed", past: "removed", noun: "job" },
  pause: { done: "Paused", not: "Not paused", past: "paused", noun: "download" },
  resume: { done: "Resumed", not: "Not resumed", past: "resumed", noun: "download" },
};

/** Names listed in a report before "and N more". */
export const REPORT_NAMES = 5;

/** How each file outcome is counted in a report, in the order it is told. */
const FILE_WORDS: ReadonlyArray<readonly [RemovedFile, string]> = [
  ["deleted", "files deleted"],
  ["missing", "already missing"],
  ["kept", "kept"],
  ["partial-deleted", "partial files deleted"],
];

/**
 * What the removals did to the files, from the server's answers:
 * `Files deleted: 7, already missing: 2, kept: 3.`; empty when none answered.
 */
export const fileSummary = (results: ReadonlyArray<typeof Outcome.Type>): string => {
  const parts = FILE_WORDS.flatMap(([file, words]) => {
    const count = results.filter((result) => result.file === file).length;
    return count === 0 ? [] : [`${words}: ${count}`];
  });
  if (parts.length === 0) return "";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};

/** What one row's removal did, from the server's answer. */
export const removalText = (name: string, file: RemovedFile): string => {
  switch (file) {
    case "deleted":
      return `Removed ${name} and deleted its file from the server.`;
    case "missing":
      return `Removed ${name}. Its file was already gone from the server.`;
    case "kept":
      return `Removed ${name} from the list. Its file stays on the server.`;
    case "partial-deleted":
      return `Removed ${name} and its partly downloaded file.`;
  }
};

/**
 * What a finished bulk action says, each target against its result: how many
 * worked (and for a removal, what happened to the files), then the ones that
 * didn't, a refusal with the server's reason told apart from no answer, where
 * the job may or may not have changed.
 */
export const batchReport = (
  action: JobAction,
  targets: ReadonlyArray<typeof Target.Type>,
  results: ReadonlyArray<typeof Outcome.Type>,
): typeof BatchReport.Type => {
  const verb = VERBS[action];
  const outcome = new Map(results.map((result) => [result.id, result]));
  const succeeded = targets.flatMap((target) => {
    const result = outcome.get(target.id);
    return result?.outcome === "done" ? [result] : [];
  });
  const done = succeeded.length;
  const files = action === "remove" ? fileSummary(succeeded) : "";
  const withFiles = (text: string) => (files === "" ? text : `${text} ${files}`);
  if (done === targets.length) {
    return {
      tone: "success",
      text: withFiles(`${verb.done} ${plural(done, verb.noun)}.`),
      failures: [],
    };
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
    text: `${withFiles(`${verb.done} ${done} of ${targets.length}.`)} ${verb.not}: ${shown.join(", ")}${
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
      .map((target) => ({
        id: target.id,
        outcome: "unconfirmed" as const,
        reason: "",
        file: null,
      })),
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

/** The model with one row's removal answered: a report of its own, beside any batch in flight. */
export const withRemoved = (model: Model, name: string, file: RemovedFile): Model => {
  const text = removalText(name, file);
  return {
    ...model,
    report: { tone: "success", text, failures: [] },
    reportOpen: false,
    announcement: text,
  };
};

/**
 * The model with a new bulk action in flight on `targets`. The live region is
 * emptied, so the next report is announced even with the same words.
 */
export const startBatch = (
  model: Model,
  action: JobAction,
  targets: ReadonlyArray<typeof Target.Type>,
  deleteFileIds: ReadonlyArray<string> = [],
): Model & { readonly batch: typeof Batch.Type } => {
  const id = model.batchCount + 1;
  return {
    ...model,
    actionError: null,
    report: null,
    announcement: "",
    trackingEnded: false,
    menuFor: null,
    batchCount: id,
    batch: { id, action, deleteFileIds, targets, results: [] },
  };
};

/**
 * Pause or resume on `jobs` (the view's, or the ticked ones'): a new batch on
 * those whose state allows it, or `null` when none does or a bulk action still
 * waits, one at a time.
 */
export const planRun = (
  model: Model,
  jobs: ReadonlyArray<Job>,
  action: "pause" | "resume",
): ReturnType<typeof startBatch> | null => {
  const targets = eligible(action, jobs);
  if (targets.length === 0 || model.batch !== null) return null;
  return startBatch(
    model,
    action,
    targets.map((job) => ({ id: job.id, name: jobName(job) })),
  );
};

/**
 * The model asking before removing `jobs`: how many, which are finished now
 * (the files the checkbox may delete), and the checkbox unticked; menus closed and the last row error gone. Nothing
 * is asked for nothing to remove, or for a bulk removal while another bulk
 * action still waits; a row's own removal may go meanwhile.
 */
export const askRemoval = (
  model: Model,
  jobs: ReadonlyArray<Job>,
  scope: Removal["scope"],
): Model =>
  jobs.length === 0 || (scope !== "row" && model.batch !== null)
    ? { ...model, menuFor: null }
    : {
        ...model,
        actionError: null,
        menuFor: null,
        confirming: {
          ids: jobs.map((job) => job.id),
          names: jobs.map(jobName),
          finishedIds: jobs.filter((job) => job.state === "done").map((job) => job.id),
          scope,
          deleteFiles: false,
        },
      };

/**
 * The confirmed bulk removal's batch: its targets stay with the action until
 * each has answered. With the box ticked it deletes the files of the jobs
 * that were finished when asked, and no other. `null` while another bulk
 * action still waits.
 */
export const confirmedBatch = (
  model: Model,
  removal: Removal,
): ReturnType<typeof startBatch> | null =>
  model.batch !== null
    ? null
    : startBatch(
        { ...model, confirming: null },
        "remove",
        removal.ids.map((id, index) => ({ id, name: removal.names[index] ?? id })),
        removal.deleteFiles ? removal.finishedIds : [],
      );
