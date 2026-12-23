import type { Html } from "effect/ui/html";

import type { JobState } from "../../domain/Job.ts";
import { button } from "../../ui/IconButton.ts";
import type { ConnectionPill } from "./connection.ts";

/**
 * The brand mark, from the extension's own icon. Decorative: the heading beside
 * it names the page.
 */
export const brandMark = <M>(h: Html.H<M>, look = "size-7 rounded-md") =>
  h.img
    .class(`${look} shrink-0`)
    .attrs({ src: "../icons/hoard.svg", alt: "", width: "28", height: "28" });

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

/** Colours of a connection pill, by what it says. */
const PILL_TONE: Readonly<Record<ConnectionPill["tone"], string>> = {
  success:
    "bg-emerald-50 text-emerald-800 ring-emerald-600/25 before:bg-emerald-500 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-400/30 dark:before:bg-emerald-400",
  danger:
    "bg-red-50 text-red-800 ring-red-600/25 before:bg-red-500 dark:bg-red-950/70 dark:text-red-300 dark:ring-red-400/30 dark:before:bg-red-400",
  warning:
    "bg-amber-50 text-amber-900 ring-amber-600/30 before:bg-amber-500 dark:bg-amber-950/70 dark:text-amber-200 dark:ring-amber-400/30 dark:before:bg-amber-400",
  neutral:
    "bg-slate-100 text-slate-700 ring-slate-500/25 before:bg-slate-400 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-400/25 dark:before:bg-slate-500",
};

/**
 * A rounded pill with a coloured dot, such as `Connected · v0.1.0`. The dot
 * repeats the colour; the words carry the meaning.
 */
export const pill = <M>(h: Html.H<M>, { text, tone }: ConnectionPill) =>
  h.span
    .class(
      `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap ring-1 ring-inset before:size-2 before:shrink-0 before:rounded-full before:content-[''] forced-colors:before:bg-[CanvasText] ${PILL_TONE[tone]}`,
    )
    .children(text);

/**
 * The window's header: the mark, the step's title, and a way to the
 * dashboard. "Open Dashboard" goes somewhere else, so it is plain text.
 */
export const windowHeader = <M>(h: Html.H<M>, title: string, openDashboard: M) =>
  h.header
    .class("flex items-center gap-3")
    .children(
      brandMark(h),
      h.h1.class("min-w-0 flex-1 text-lg font-semibold tracking-tight").children(title),
      button(h, { kind: "text", label: "Open Dashboard", onClick: openDashboard }),
    );
