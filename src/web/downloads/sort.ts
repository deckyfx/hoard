/**
 * The order of the downloads list: the sortable columns, how each compares,
 * which way a column starts, and what a sort announces. Pure, so the column
 * heads, the cards' Sort menu and the tests share one set of rules.
 */
import { Schema } from "effect";

import { isFinished, type Job, type JobState } from "../../domain/Job.ts";
import { jobName } from "../shared/parts.ts";
import type { DownloadsView } from "./list.ts";

/** A sortable column. `queue` is the order downloads start in, for the Unfinished view only. */
export const SortKey = Schema.Literals(["queue", "name", "size", "status", "added"]);

/** Decoded form of {@link SortKey}. */
export type SortKey = typeof SortKey.Type;

/** Which way a column is sorted. */
export const SortDirection = Schema.Literals(["asc", "desc"]);

/** Decoded form of {@link SortDirection}. */
export type SortDirection = typeof SortDirection.Type;

/** The order states sort in: what needs attention first. */
const STATE_ORDER: Readonly<Record<JobState, number>> = {
  downloading: 0,
  resolving: 1,
  "post-processing": 2,
  queued: 3,
  paused: 4,
  failed: 5,
  done: 6,
};

/** The sort as the address holds it: a sort it leaves out is the view's own. */
export interface SortSearch {
  readonly sort?: SortKey;
  readonly dir: SortDirection;
}

/** The order a view opens in: Unfinished as the queue, the others newest first. */
const defaultSort = (view: DownloadsView): SortKey => (view === "unfinished" ? "queue" : "added");

/** The sort keys a view offers. */
export const sortKeysOf = (view: DownloadsView): ReadonlyArray<SortKey> =>
  SortKey.literals.filter((key) => key !== "queue" || view === "unfinished");

/** The order shown for an address. The queue has one direction, and only Unfinished shows it. */
export const sortOf = (
  search: SortSearch & { readonly view: DownloadsView },
): { readonly sort: SortKey; readonly dir: SortDirection } => {
  const { view, sort = defaultSort(view), dir } = search;
  if (sort !== "queue") return { sort, dir };
  return view === "unfinished" ? { sort, dir: "asc" } : { sort: "added", dir: "desc" };
};

/** The address's sort for an order in `view`; the view's own order leaves it out. */
export const sortSearch = (
  view: DownloadsView,
  sort: SortKey,
  dir: SortDirection,
): { readonly sort: SortKey | undefined; readonly dir: SortDirection } => ({
  sort: sort === defaultSort(view) ? undefined : sort,
  dir: sort === "queue" ? "desc" : dir,
});

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** In the queue's order: what runs, what waits, then what neither runs nor waits. */
const queueRank = (state: JobState): number =>
  state === "queued" ? 1 : state === "paused" || isFinished(state) ? 2 : 0;

/** Compares two jobs by one column, ascending; {@link sortJobs} puts unknown sizes last. */
const compare = (key: SortKey, a: Job, b: Job): number => {
  switch (key) {
    case "queue": {
      const rank = queueRank(a.state);
      return rank - queueRank(b.state) || (rank === 2 ? 0 : a.queuePosition - b.queuePosition);
    }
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
  queue: "asc",
  name: "asc",
  size: "desc",
  status: "asc",
  added: "desc",
};

/** The sort after a click on `clicked`: the same column turns around (but the queue), another starts afresh. */
export const nextSort = (
  current: SortKey,
  direction: SortDirection,
  clicked: SortKey,
): { readonly sort: SortKey; readonly dir: SortDirection } =>
  clicked === current && clicked !== "queue"
    ? { sort: clicked, dir: direction === "asc" ? "desc" : "asc" }
    : { sort: clicked, dir: FIRST_DIRECTION[clicked] };

/** How each column is named in words, for the sort control and the announcement. */
export const SORT_LABEL: Readonly<Record<SortKey, string>> = {
  queue: "Queue order",
  name: "Name",
  size: "Size",
  status: "Status",
  added: "Added",
};

/** What a sort announces: "Sorted by date added, descending." */
export const sortAnnouncement = (sort: SortKey, dir: SortDirection): string =>
  sort === "queue"
    ? "In queue order."
    : `Sorted by ${sort === "added" ? "date added" : SORT_LABEL[sort].toLowerCase()}, ${
        dir === "asc" ? "ascending" : "descending"
      }.`;
