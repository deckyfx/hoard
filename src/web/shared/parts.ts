import type { Html } from "effect/ui/html";

import type { Job, JobState } from "../../domain/Job.ts";
import { button } from "../../ui/IconButton.ts";
import { FAILURE, HINT } from "./styles.ts";

/**
 * The brand mark: the extension's icon, drawn inline so the bundle needs no
 * image. Decorative: the text beside it names the app.
 */
export const brandMark = <M>(h: Html.H<M>, size = "size-8") =>
  h.svg
    .class(`${size} shrink-0`)
    .attrs({ viewBox: "0 0 128 128", "aria-hidden": "true" })
    .children(
      h.rect.attrs({ width: "128", height: "128", rx: "28", fill: "#059669" }),
      h.path.attrs({
        fill: "#fff",
        stroke: "#fff",
        "stroke-width": "4",
        "stroke-linejoin": "round",
        d: "M30 22H48V46H80V22H98V78H105L89 106L73 78H80V62H48V78H55L39 106L23 78H30Z",
      }),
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
  h.p.class(`flex items-center gap-2 py-6 ${HINT}`).children(spinner(h), text);

/** A boxed failure that screen readers announce. */
export const failure = <M>(h: Html.H<M>, text: string) =>
  h.p.class(FAILURE).attr("role", "alert").children(text);

/** How each state reads. */
export const STATE_LABEL: Readonly<Record<JobState, string>> = {
  queued: "Queued",
  resolving: "Resolving",
  downloading: "Downloading",
  "post-processing": "Processing",
  done: "Done",
  failed: "Failed",
  paused: "Paused",
  cancelled: "Cancelled",
};

/** Tint of a state, so a list can be scanned by colour as well as by word. */
const STATE_TONE: Readonly<Record<JobState, string>> = {
  queued: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  resolving: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  downloading: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  "post-processing": "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  done: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  paused: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  cancelled: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

const PILL =
  "inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap before:size-1.5 before:rounded-full before:bg-current before:content-['']";

/** The pill that names a job's state. */
export const statePill = <M>(h: Html.H<M>, state: JobState) =>
  h.span.class(`${PILL} ${STATE_TONE[state]}`).children(STATE_LABEL[state]);

/** A pill for a key: active or revoked. */
export const keyPill = <M>(h: Html.H<M>, revoked: boolean) =>
  h.span
    .class(
      `${PILL} ${
        revoked
          ? "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
          : "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
      }`,
    )
    .children(revoked ? "Revoked" : "Active");

/** A name for a job the engine hasn't named yet: the last part of its path, decoded, or the URL. */
export const jobName = (job: Pick<Job, "fileName" | "url">): string => {
  if (job.fileName !== null) return job.fileName;
  const last = URL.parse(job.url)?.pathname.split("/").filter(Boolean).pop();
  if (last === undefined) return job.url;
  try {
    return decodeURIComponent(last);
  } catch {
    // A stray `%` is shown as it is.
    return last;
  }
};

/** The host a job downloads from, such as `example.com`. */
export const jobHost = (job: Pick<Job, "url">): string => URL.parse(job.url)?.host ?? job.url;

/**
 * A dialog's title with a Close button beside it. The heading is an `h1`: a
 * modal dialog is a page of its own.
 */
export const dialogTitle = <M>(h: Html.H<M>, id: string, title: string, close: M | null) =>
  h.div.class("flex items-start justify-between gap-4").children(
    h.h1.class("pt-1.5 text-lg font-semibold text-balance").attr("id", id).children(title),
    close === null
      ? null
      : button(h, {
          kind: "icon",
          // A page may hold several dialogs: each Close names its own tooltip.
          key: `close:${id}`,
          label: "Close",
          icon: "close",
          onClick: close,
          className: "-mt-1 -mr-2",
        }),
  );
