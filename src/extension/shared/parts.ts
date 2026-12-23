import type { Html } from "effect/ui/html";

import type { JobState } from "../../domain/Job.ts";

/**
 * The brand mark, from the extension's own icon. Decorative: the heading beside
 * it names the page.
 */
export const brandMark = <M>(h: Html.H<M>, size = "size-7") =>
  h.img
    .class(`${size} shrink-0 rounded-md`)
    .attrs({ src: "../icons/hoard.svg", alt: "", width: "28", height: "28" });

/** A page or step title with the brand mark. */
export const pageHeading = <M>(h: Html.H<M>, title: string) =>
  h.div
    .class("flex items-center gap-3")
    .children(
      brandMark(h),
      h.h1.class("min-w-0 text-lg font-semibold tracking-tight").children(title),
    );

/** A turning ring beside a wait, still for people who prefer less motion. */
export const spinner = <M>(h: Html.H<M>) =>
  h.span
    .class(
      "inline-block size-4 shrink-0 rounded-full border-2 border-slate-300 border-t-emerald-600 motion-safe:animate-spin dark:border-slate-600 dark:border-t-emerald-400",
    )
    .attr("aria-hidden", "true");

/** A message with a spinner, for something loading. */
export const waiting = <M>(h: Html.H<M>, text: string) =>
  h.p
    .class("mt-6 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400")
    .children(spinner(h), text);

/** Dot and tint of a job's state, so a list can be scanned by colour as well as by word. */
export const STATE_TONE: Readonly<Record<JobState, string>> = {
  queued: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  resolving: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  downloading: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  "post-processing": "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  done: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  paused: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
};

/** Tint of a job that was removed from Hoard: no longer a state, so not in {@link STATE_TONE}. */
export const REMOVED_TONE = "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";

/** The pill that names a job's state. */
export const STATE_BADGE =
  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium before:size-1.5 before:rounded-full before:bg-current before:content-['']";
