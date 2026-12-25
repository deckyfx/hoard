/**
 * What the downloads list shows: the views of the sidebar, the search, the
 * summary and the actions each state allows. Pure, so the sidebar, the table
 * and the tests share one set of rules. The order is in `sort.ts`.
 */
import { Option, Schema } from "effect";

import type { ApiKeyInfo } from "../../domain/ApiKey.ts";
import type { Category } from "../../domain/Category.ts";
import { DASHBOARD, isFinished, isRunning, type Job, type JobState } from "../../domain/Job.ts";
import { CATEGORY_LOOK } from "../../ui/categoryLook.ts";
import type { IconName } from "../../ui/icons.ts";
import { formatBytes } from "../shared/format.ts";
import { jobHost, jobName } from "../shared/parts.ts";

/** The views of the downloads list, one per sidebar entry. */
export const DownloadsView = Schema.Literals(["all", "unfinished", "finished"]);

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
    view: "finished",
    label: "Finished",
    title: "Finished",
    icon: "done",
    empty: "Nothing has finished yet.",
  },
];

/** The entry of {@link VIEWS} for `view`. */
export const viewInfo = (view: DownloadsView): ViewInfo =>
  VIEWS.find((info) => info.view === view) ?? VIEWS[0]!;

/**
 * Whether a job in `state` shows under `view`. Finished is a job that is done;
 * every other state, a failed one too, is unfinished: it can still be resumed
 * or removed, and it has no file to keep.
 */
export const inView = (view: DownloadsView, state: JobState): boolean => {
  switch (view) {
    case "all":
      return true;
    case "unfinished":
      return state !== "done";
    case "finished":
      return state === "done";
  }
};

/** What the address picks: a view, and one category of it or every one. */
export interface Shown {
  readonly view: DownloadsView;
  readonly category?: string | undefined;
}

/** Whether a job shows for what the address picks. */
export const isShown = ({ view, category }: Shown, job: Pick<Job, "state" | "category">): boolean =>
  inView(view, job.state) && (category === undefined || job.category === category);

/**
 * How what the address picks is named and drawn: a category by its own name.
 *
 * @param categories - `null` while they are not known.
 */
export const shownInfo = (
  { view, category }: Shown,
  categories: ReadonlyArray<Category> | null,
): ViewInfo => {
  if (category === undefined) return viewInfo(view);
  const found = categories?.find(({ id }) => id === category);
  const name = found?.name ?? (categories === null ? "Category" : "Deleted category");
  return {
    view,
    label: name,
    title: name,
    icon: CATEGORY_LOOK[found?.icon ?? "file"].icon,
    empty: "No downloads in this category.",
  };
};

/** How many jobs each category has, by its id. */
export const countByCategory = (
  jobs: ReadonlyArray<Pick<Job, "category">>,
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const { category } of jobs) counts.set(category, (counts.get(category) ?? 0) + 1);
  return counts;
};

/** How many jobs each view shows. */
export const countByView = (
  jobs: ReadonlyArray<Pick<Job, "state">>,
): Readonly<Record<DownloadsView, number>> => {
  const finished = jobs.filter((job) => job.state === "done").length;
  return { all: jobs.length, unfinished: jobs.length - finished, finished };
};

/** What the status bar counts: what runs, waits and rests. */
export const countRunning = (
  jobs: ReadonlyArray<Pick<Job, "state">>,
): { readonly downloading: number; readonly queued: number; readonly paused: number } => ({
  downloading: jobs.filter((job) => isRunning(job.state)).length,
  queued: jobs.filter((job) => job.state === "queued").length,
  paused: jobs.filter((job) => job.state === "paused").length,
});

/** A change of state the user can ask for. */
export type JobAction = "pause" | "resume" | "remove";

/** Whether the server lets `action` run on a job in `state`. Any job can be removed. */
export const allows = (action: JobAction, state: JobState): boolean => {
  switch (action) {
    case "pause":
      return !isFinished(state) && state !== "paused";
    case "resume":
      return state === "paused";
    case "remove":
      return true;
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
  const deleted = !keys.value.some((key) => key.id === job.createdByKeyId);
  return deleted ? `from ${job.createdBy} (deleted)` : `from ${job.createdBy}`;
};

/**
 * Whether a job matches what was typed in the search: every word must be in
 * its file name, host or creator, ignoring case.
 */
export const matchesSearch = (job: Job, query: string): boolean => {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [jobName(job), jobHost(job), job.createdBy ?? ""].join("\n").toLocaleLowerCase();
  return words.every((word) => haystack.includes(word));
};

/** `1 item` or `3 items`. */
export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** The line under a view's title: `24 items · 8.5 GiB total · 2 downloading`. */
export const summarize = (jobs: ReadonlyArray<Job>): string => {
  const total = jobs.reduce((sum, job) => sum + (job.sizeBytes ?? 0), 0);
  const running = jobs.filter((job) => isRunning(job.state)).length;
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
 * done. A queued or failed job with nothing yet has none, and a
 * paused one keeps its frozen bar only if some bytes arrived.
 */
export const hasProgress = (job: Pick<Job, "state" | "doneBytes">): boolean =>
  isRunning(job.state) || job.state === "done" || job.doneBytes > 0;
