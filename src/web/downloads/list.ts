/**
 * What the downloads list shows and in which order: the views of the
 * sidebar, the search, the sort and the actions each state allows. Pure, so
 * the sidebar, the table and the tests share one set of rules.
 */
import { Schema } from "effect";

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

/** A sortable column. */
export const SortKey = Schema.Literals(["name", "size", "status", "added"]);

/** Decoded form of {@link SortKey}. */
export type SortKey = typeof SortKey.Type;

/** Which way a column is sorted. */
export const SortDirection = Schema.Literals(["asc", "desc"]);

/** Decoded form of {@link SortDirection}. */
export type SortDirection = typeof SortDirection.Type;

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
 * Who added a job, for its row: `from laptop`, `from laptop (revoked)` or
 * `from dashboard`; `null` for jobs from before this was recorded. A key is
 * matched by id, since a revoked key's name may be in use again.
 */
export const sourceLabel = (job: Job, keys: ReadonlyArray<ApiKeyInfo>): string | null => {
  if (job.createdBy === null) return null;
  if (job.createdByKeyId === null) {
    return job.createdBy === DASHBOARD ? "from dashboard" : `from ${job.createdBy}`;
  }
  const key = keys.find((candidate) => candidate.id === job.createdByKeyId);
  return key?.revokedAt ? `from ${job.createdBy} (revoked)` : `from ${job.createdBy}`;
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

/** The order states sort in: what needs attention first. */
const STATE_ORDER: Readonly<Record<JobState, number>> = {
  downloading: 0,
  resolving: 1,
  "post-processing": 2,
  queued: 3,
  paused: 4,
  failed: 5,
  done: 6,
  cancelled: 7,
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Compares two jobs by one column, ascending; {@link sortJobs} puts unknown sizes last. */
const compare = (key: SortKey, a: Job, b: Job): number => {
  switch (key) {
    case "name":
      return collator.compare(jobName(a), jobName(b));
    case "size":
      return (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0);
    case "status":
      return STATE_ORDER[a.state] - STATE_ORDER[b.state];
    case "added":
      return a.createdAt.localeCompare(b.createdAt);
  }
};

/** The jobs in the order the table shows: by `key` and `direction`, newest first among equals. */
export const sortJobs = (
  jobs: ReadonlyArray<Job>,
  key: SortKey,
  direction: SortDirection,
): ReadonlyArray<Job> => {
  const factor = direction === "asc" ? 1 : -1;
  return [...jobs].sort((a, b) => {
    // An unknown size goes last whichever way the column runs: the direction
    // applies only between two known sizes.
    if (key === "size" && (a.sizeBytes === null) !== (b.sizeBytes === null)) {
      return a.sizeBytes === null ? 1 : -1;
    }
    return factor * compare(key, a, b) || b.createdAt.localeCompare(a.createdAt);
  });
};

/** The direction a column starts in when first chosen: names A to Z, the rest largest or newest first. */
export const FIRST_DIRECTION: Readonly<Record<SortKey, SortDirection>> = {
  name: "asc",
  size: "desc",
  status: "asc",
  added: "desc",
};

/** The sort after a click on `clicked`: the same column turns around, another starts afresh. */
export const nextSort = (
  current: SortKey,
  direction: SortDirection,
  clicked: SortKey,
): { readonly sort: SortKey; readonly dir: SortDirection } =>
  clicked === current
    ? { sort: clicked, dir: direction === "asc" ? "desc" : "asc" }
    : { sort: clicked, dir: FIRST_DIRECTION[clicked] };

/** How each column is named in words, for the sort control and the announcement. */
export const SORT_LABEL: Readonly<Record<SortKey, string>> = {
  name: "Name",
  size: "Size",
  status: "Status",
  added: "Added",
};

/** What a sort announces: "Sorted by date added, descending." */
export const sortAnnouncement = (sort: SortKey, dir: SortDirection): string =>
  `Sorted by ${sort === "added" ? "date added" : SORT_LABEL[sort].toLowerCase()}, ${
    dir === "asc" ? "ascending" : "descending"
  }.`;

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

/** Percent done, or `null` when the size is unknown. */
export const percentOf = ({ state, sizeBytes, doneBytes }: Job): number | null =>
  state === "done"
    ? 100
    : sizeBytes === null || sizeBytes === 0
      ? null
      : Math.min(100, Math.floor((doneBytes / sizeBytes) * 100));

/** Splits what was typed in the tags field: comma separated, trimmed, without blanks or repeats. */
export const parseTags = (text: string): ReadonlyArray<string> => [
  ...new Set(
    text
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
  ),
];
