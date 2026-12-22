/**
 * The bulk actions of the top bar: Resume, Pause | Cancel | Refresh, icon
 * only, in one toolbar with a single tab stop. Each acts on the ticked rows
 * of the current view whose state allows it, and is disabled (still
 * focusable) when none does.
 */
import type { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { separator } from "../../shell/Panel.ts";
import { allows, type JobAction, plural } from "../list.ts";
import {
  type Batch,
  type BatchReport,
  DownloadsMessage,
  type H,
  type Outcome,
  type Target,
} from "./model.ts";

/** The ticked jobs `action` applies to. */
export const eligible = (action: JobAction, ticked: ReadonlyArray<Job>): ReadonlyArray<Job> =>
  ticked.filter((job) => allows(action, job.state));

/** How a bulk button names itself: what it does and to how many. */
const bulkLabel = (verb: string, count: number): string =>
  count === 0 ? `${verb} selected downloads` : `${verb} ${plural(count, "download")}`;

/**
 * The toolbar, given the ticked jobs of the current view. Refresh joins it on
 * a wide screen; on a phone it sits in the selection bar without it.
 */
export const bulkActions = (
  h: H,
  ticked: ReadonlyArray<Job>,
  refreshing: boolean | null,
  /** A bulk action still waits for answers: the next one waits too. */
  pending = false,
) => {
  const bulk = (action: JobAction, verb: string, icon: "resume" | "pause" | "cancel") => {
    const count = eligible(action, ticked).length;
    return button(h, {
      kind: "icon",
      ghost: true,
      key: `bulk:${action}`,
      label: bulkLabel(verb, count),
      icon,
      tone: action === "cancel" ? "danger" : "neutral",
      softDisabled: count === 0 || pending,
      onClick: DownloadsMessage.ClickedBulk({ action }),
    });
  };
  return h.div
    .class("flex items-center gap-0.5")
    .attrs({ role: "toolbar", "aria-label": "Selected downloads", focusgroup: "toolbar wrap" })
    .children(
      h.div
        .class("flex items-center gap-0.5")
        .attrs({ role: "group", "aria-label": "Run" })
        .children(bulk("resume", "Resume", "resume"), bulk("pause", "Pause", "pause")),
      separator(h),
      bulk("cancel", "Cancel", "cancel"),
      refreshing === null ? null : separator(h),
      refreshing === null ? null : refreshButton(h, refreshing),
    );
};

/** Asks for the list now. */
export const refreshButton = (h: H, refreshing: boolean) =>
  button(h, {
    kind: "icon",
    ghost: true,
    key: "refresh",
    label: "Refresh the list",
    icon: "refresh",
    busy: refreshing,
    onClick: DownloadsMessage.ClickedRefresh(),
  });

/**
 * A phone's selection bar, in place of the status bar while rows are ticked:
 * how many, the bulk actions, and a way to clear the selection.
 */
export const selectionBar = (h: H, ticked: ReadonlyArray<Job>, pending: boolean) =>
  h.div.class("selection-bar").children(
    button(h, {
      kind: "icon",
      ghost: true,
      key: "clear-selection",
      label: "Clear selection",
      icon: "close",
      onClick: DownloadsMessage.ClearedSelection(),
    }),
    h.p
      .class("min-w-0 flex-1 truncate text-sm font-medium tabular-nums")
      .attr("aria-live", "polite")
      .children(ticked.length === 0 ? "Select downloads" : `${ticked.length} selected`),
    bulkActions(h, ticked, null, pending),
  );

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
