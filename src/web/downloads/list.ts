/**
 * What the downloads list shows: the views of the sidebar, the search, the
 * summary and the actions each state allows. Pure, so the sidebar, the table
 * and the tests share one set of rules. The order is in `sort.ts`.
 */
import { Option, Schema } from "effect";

import type { ApiKeyInfo } from "../../domain/ApiKey.ts";
import { DASHBOARD, isFinished, type Job, type JobState } from "../../domain/Job.ts";
import type { IconName } from "../../ui/icons.ts";
import { formatBytes } from "../shared/format.ts";
import { jobHost, jobName } from "../shared/parts.ts";

/** The views of the downloads list, one per sidebar entry. */
export const DownloadsView = Schema.Literals([
  "all",
  "unfinished",
  "downloading",
  "queued",
  "paused",
  "finished",
  "failed",
  "cancelled",
]);

/** Decoded form of {@link DownloadsView}. */
export type DownloadsView = typeof DownloadsView.Type;

/** How a view is named and drawn, and what it says when empty. */
export interface ViewInfo {
  readonly view: DownloadsView;
  /** The sidebar label. */
  readonly label: string;
  /** The heading of the main panel. */
  readonly title: string;
  readonly icon: IconName;
  /** Said when the view has nothing, though other views do. */
  readonly empty: string;
}

/** The views in the order the sidebar lists them. Adding one is one entry here. */
export const VIEWS: ReadonlyArray<ViewInfo> = [
  {
    view: "all",
    label: "All",
    title: "All downloads",
    icon: "all",
    empty: "No downloads yet.",
  },
  {
    view: "unfinished",
    label: "Unfinished",
    title: "Unfinished",
    icon: "unfinished",
    empty: "Everything has finished.",
  },
  {
    view: "downloading",
    label: "Downloading",
    title: "Downloading",
    icon: "downloading",
    empty: "Nothing is downloading right now.",
  },
  { view: "queued", label: "Queued", title: "Queued", icon: "queued", empty: "Nothing waits." },
  {
    view: "paused",
    label: "Paused",
    title: "Paused",
    icon: "paused",
    empty: "Nothing is paused.",
  },
  {
    view: "finished",
    label: "Finished",
    title: "Finished",
    icon: "done",
    empty: "Nothing has finished yet.",
  },
  {
    view: "failed",
    label: "Failed",
    title: "Failed",
    icon: "failed",
    empty: "Nothing has failed.",
  },
  {
    view: "cancelled",
    label: "Cancelled",
    title: "Cancelled",
    icon: "cancelled",
    empty: "Nothing was cancelled.",
  },
];

/** The entry of {@link VIEWS} for `view`. */
export const viewInfo = (view: DownloadsView): ViewInfo =>
  VIEWS.find((info) => info.view === view) ?? VIEWS[0]!;

/** States that are moving data or about to. */
const RUNNING: ReadonlySet<JobState> = new Set(["resolving", "downloading", "post-processing"]);

/** Whether a job in `state` shows under `view`. */
export const inView = (view: DownloadsView, state: JobState): boolean => {
  switch (view) {
    case "all":
      return true;
    case "unfinished":
      return !isFinished(state);
    case "downloading":
      return RUNNING.has(state);
    case "finished":
      return state === "done";
    default:
      return state === view;
  }
};

/** How many jobs each view shows. */
export const countByView = (
  jobs: ReadonlyArray<Pick<Job, "state">>,
): Readonly<Record<DownloadsView, number>> => {
  const counts = Object.fromEntries(VIEWS.map(({ view }) => [view, 0])) as Record<
    DownloadsView,
    number
  >;
  for (const job of jobs) {
    for (const { view } of VIEWS) if (inView(view, job.state)) counts[view] += 1;
  }
  return counts;
};

/** A change of state the user can ask for. */
export type JobAction = "pause" | "resume" | "cancel";

/** Whether the server lets `action` run on a job in `state`. */
export const allows = (action: JobAction, state: JobState): boolean => {
  switch (action) {
    case "pause":
      return !isFinished(state) && state !== "paused";
    case "resume":
      return state === "paused";
    case "cancel":
      return !isFinished(state);
  }
};

/**
 * Who added a job, for its row: `from laptop`, `from laptop (deleted)` or
 * `from dashboard`; `null` for jobs from before this was recorded. A key is
 * matched by id, since a deleted key's name may be in use again. A key that is
 * not in the list was deleted; until the list has loaded (`keys` is none),
 * nothing is marked, so no row flashes `(deleted)` while it loads.
 */
export const sourceLabel = (
  job: Job,
  keys: Option.Option<ReadonlyArray<ApiKeyInfo>>,
): string | null => {
  if (job.createdBy === null) return null;
  if (job.createdByKeyId === null) {
    return job.createdBy === DASHBOARD ? "from dashboard" : `from ${job.createdBy}`;
  }
  if (Option.isNone(keys)) return `from ${job.createdBy}`;
  const key = keys.value.find((candidate) => candidate.id === job.createdByKeyId);
  if (key === undefined) return `from ${job.createdBy} (deleted)`;
  return key.revokedAt ? `from ${job.createdBy} (revoked)` : `from ${job.createdBy}`;
};

/**
 * Whether a job matches what was typed in the search: every word must be in
 * its file name, host, tags or creator, ignoring case.
 */
export const matchesSearch = (job: Job, query: string): boolean => {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [jobName(job), jobHost(job), ...job.tags, job.createdBy ?? ""]
    .join("\n")
    .toLocaleLowerCase();
  return words.every((word) => haystack.includes(word));
};

/** `1 item` or `3 items`. */
export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** The line under a view's title: `24 items · 8.5 GiB total · 2 downloading`. */
export const summarize = (jobs: ReadonlyArray<Job>): string => {
  const total = jobs.reduce((sum, job) => sum + (job.sizeBytes ?? 0), 0);
  const running = jobs.filter((job) => RUNNING.has(job.state)).length;
  return [
    plural(jobs.length, "item"),
    ...(total > 0 ? [`${formatBytes(total)} total`] : []),
    ...(running > 0 ? [`${running} downloading`] : []),
  ].join(" · ");
};

/** The speed of every running job together, in bytes per second. */
export const totalSpeed = (jobs: ReadonlyArray<Job>): number =>
  jobs.reduce((sum, job) => sum + (job.state === "downloading" ? job.speedBps : 0), 0);

/**
 * Whether a job has progress worth a bar: it runs, it has bytes, or it is
 * done. A queued, cancelled or failed job with nothing yet has none, and a
 * paused one keeps its frozen bar only if some bytes arrived.
 */
export const hasProgress = (job: Pick<Job, "state" | "doneBytes">): boolean =>
  RUNNING.has(job.state) || job.state === "done" || job.doneBytes > 0;

/** Splits what was typed in the tags field: comma separated, trimmed, without blanks or repeats. */
export const parseTags = (text: string): ReadonlyArray<string> => [
  ...new Set(
    text
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
  ),
];
