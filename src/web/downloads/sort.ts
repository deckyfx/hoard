/**
 * The order of the downloads list: the sortable columns, how each compares,
 * which way a column starts, and what a sort announces. Pure, so the column
 * heads, the cards' Sort menu and the tests share one set of rules.
 */
import { Schema } from "effect";

import type { Job, JobState } from "../../domain/Job.ts";
import { jobName } from "../shared/parts.ts";

/** A sortable column. */
export const SortKey = Schema.Literals(["name", "size", "status", "added"]);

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
