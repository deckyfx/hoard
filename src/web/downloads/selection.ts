/**
 * The ticked rows and the long press that ticks a card, apart from drawing
 * them. Pure, so the page's handlers stay one or two lines.
 */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { Job } from "../../domain/Job.ts";
import type { DownloadsRoute } from "../routes.ts";
import type { Model } from "./components/model.ts";
import { type DownloadsView, inView, matchesSearch } from "./list.ts";

/** The selection with `id` ticked or unticked. */
export const toggleRow = (
  selected: ReadonlyArray<string>,
  id: string,
  checked: boolean,
): ReadonlyArray<string> =>
  checked ? [...new Set([...selected, id])] : selected.filter((one) => one !== id);

/** The selection with every one of `ids` ticked or unticked, as the head's box does. */
export const toggleAll = (
  selected: ReadonlyArray<string>,
  ids: ReadonlyArray<string>,
  checked: boolean,
): ReadonlyArray<string> =>
  checked ? [...new Set([...selected, ...ids])] : selected.filter((one) => !ids.includes(one));

/**
 * The jobs the page shows in `view` for `query`. A ticked row outside them
 * stays ticked but is not acted on.
 */
export const shownIn = (
  jobs: ReadonlyArray<Job>,
  view: DownloadsView,
  query: string,
): ReadonlyArray<Job> => jobs.filter((job) => inView(view, job.state) && matchesSearch(job, query));

/** The jobs of the list query, or none yet. */
export const jobsOf = (result: AsyncResult.AsyncResult<ReadonlyArray<Job>, unknown>) =>
  Option.getOrElse(AsyncResult.value(result), () => []);

/** The jobs the page shows now: its view's, as searched. What the bulk actions act on. */
export const shownNow = (
  result: AsyncResult.AsyncResult<ReadonlyArray<Job>, unknown>,
  route: DownloadsRoute,
  query: string,
): ReadonlyArray<Job> => shownIn(jobsOf(result), route.search.view, query);

/** The ticked ones among `jobs`. */
export const tickedOf = (jobs: ReadonlyArray<Job>, selected: ReadonlyArray<string>) => {
  const ticked = new Set(selected);
  return jobs.filter((job) => ticked.has(job.id));
};

/** How far a finger may drift, in CSS pixels, and still hold a card. */
export const DRIFT = 10;

/** Whether a press at `pressing` has drifted too far to be a hold, now at `x`, `y`. */
export const drifted = (pressing: NonNullable<Model["pressing"]>, x: number, y: number): boolean =>
  Math.hypot(x - pressing.x, y - pressing.y) > DRIFT;

/**
 * The model once a press has lasted: the card is ticked and selection mode
 * opens. A timer of an older press, or one that ended, changes nothing.
 */
export const held = (model: Model, token: number): Model => {
  const pressing = model.pressing;
  if (pressing === null || pressing.token !== token) return model;
  return {
    ...model,
    pressing: null,
    selecting: true,
    menuFor: null,
    selected: toggleRow(model.selected, pressing.id, true),
  };
};
