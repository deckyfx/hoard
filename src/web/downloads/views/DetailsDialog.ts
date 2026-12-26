/** The dialog that shows everything known of one download, and its log. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../../domain/ApiError.ts";
import type { Category } from "../../../domain/Category.ts";
import type { Job, JobEngine, JobLogEntry, LogLevel, Media } from "../../../domain/Job.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { percentOf } from "../../../ui/Meter.ts";
import { formatBytes, formatDateTime, formatLogTime, formatSpeed } from "../../shared/format.ts";
import { jobName, waiting } from "../../shared/parts.ts";
import { DownloadsMessage, type H } from "../components/model.ts";
import { scrollingName } from "./JobName.ts";
import { statusLabel } from "./RowCells.ts";

/** What downloads it, in words. */
const ENGINE_LABEL: Readonly<Record<JobEngine, string>> = {
  aria2: "aria2, for direct links",
  ytdlp: "yt-dlp, for pages with video or sound",
  auto: "Chosen when it starts",
};

/** What is taken from a page, such as `Video up to 1080p, subtitles en, ja`. */
export const mediaWords = ({ kind, maxHeight, subtitles = [] }: Media): string => {
  if (kind === "audio") return "Sound only";
  const video = maxHeight === null ? "Best video" : `Video up to ${maxHeight}p`;
  return subtitles.length === 0
    ? video
    : `${video}, subtitles ${subtitles.map(({ lang, auto }) => (auto ? `${lang} (automatic)` : lang)).join(", ")}`;
};

/** How much has arrived, such as `1.0 GiB of 4.0 GiB (25%)`. */
export const sizeWords = (job: Pick<Job, "state" | "sizeBytes" | "doneBytes">): string => {
  if (job.sizeBytes === null) {
    return job.doneBytes === 0 ? "Unknown" : `${formatBytes(job.doneBytes)} so far`;
  }
  if (job.state === "done") return formatBytes(job.sizeBytes);
  const percent = percentOf(job);
  const amount = `${formatBytes(job.doneBytes)} of ${formatBytes(job.sizeBytes)}`;
  return percent === null ? amount : `${amount} (${percent}%)`;
};

/** Each level's colour, and the word that goes with it, so it is not told by colour alone. */
const LEVEL: Readonly<Record<LogLevel, { readonly word: string | null; readonly tone: string }>> = {
  info: { word: null, tone: "" },
  warning: { word: "Warning", tone: "text-amber-800 dark:text-amber-300" },
  error: { word: "Error", tone: "text-red-700 dark:text-red-400" },
};

/** One entry: when, how serious, and what happened. */
const entry = (h: H, { id, at, level, text }: JobLogEntry) => {
  const { word, tone } = LEVEL[level];
  return h.li
    .key(String(id))
    .class("log-entry")
    .children(
      h.time
        .class("text-slate-500 tabular-nums dark:text-slate-400")
        .attrs({ datetime: at, title: formatDateTime(at) })
        .children(formatLogTime(at)),
      h.span
        .class(`min-w-0 wrap-anywhere ${tone}`)
        .children(word === null ? null : h.span.class("font-semibold").children(`${word}: `), text),
    );
};

/** The entries, newest first, or why there are none; both when only the last refresh failed. */
const logBody = (
  h: H,
  log: AsyncResult.AsyncResult<ReadonlyArray<JobLogEntry>, ApiError>,
  labelId: string,
) => {
  const entries = Option.getOrNull(AsyncResult.value(log));
  const problem = Option.match(AsyncResult.error(log), {
    onNone: () => null,
    onSome: ({ reason }) =>
      Notice(h, "danger", { className: "mt-2" }).key("problem").children(reason),
  });
  if (entries === null) return problem ?? waiting(h, "Loading the log…");
  const list =
    entries.length === 0
      ? h.p.class(`mt-2 ${HINT}`).children("Nothing was logged for this download.")
      : h.ol
          .class("log mt-2")
          // It scrolls, so the keyboard must reach it.
          .attrs({ tabindex: "0", "aria-labelledby": labelId, role: "list" })
          .children(entries.toReversed().map((one) => entry(h, one)));
  return [problem, list.key("entries")];
};

/** One fact: its name and its value. */
const fact = (h: H, name: string, value: string | null) =>
  value === null
    ? null
    : h.div
        .key(name)
        .class("min-w-0")
        .children(
          h.dt.class("text-xs text-slate-500 dark:text-slate-400").children(name),
          h.dd.class("mt-0.5 text-sm wrap-anywhere").children(value),
        );

/** What the dialog needs besides the jobs. */
export interface DetailsContext {
  readonly jobs: ReadonlyArray<Job>;
  readonly categories: ReadonlyArray<Category> | null;
  readonly log: AsyncResult.AsyncResult<ReadonlyArray<JobLogEntry>, ApiError>;
  /** Who added the job, such as `from dashboard`; `null` when that is not known. */
  readonly sourceOf: (job: Job) => string | null;
}

/** The dialog; it stays in the page, closed, while no download's details are shown. */
export const detailsDialog = (h: H, open: string | null, context: DetailsContext) => {
  const titleId = h.id("details-title");
  const logId = h.id("details-log");
  const job = context.jobs.find(({ id }) => id === open);
  const close = DownloadsMessage.ClosedDetails();

  const facts = (shown: Job) => {
    const source = context.sourceOf(shown);
    const added = formatDateTime(shown.createdAt);
    return h.dl
      .class("details-facts mt-4")
      .children(
        fact(h, "Size", sizeWords(shown)),
        fact(h, "Speed", shown.state === "downloading" ? formatSpeed(shown.speedBps) : null),
        fact(
          h,
          "Category",
          context.categories?.find(({ id }) => id === shown.category)?.name ?? null,
        ),
        fact(
          h,
          "Saved in",
          shown.state !== "done"
            ? null
            : shown.folder === ""
              ? "The download folder"
              : `The folder ${shown.folder}`,
        ),
        fact(h, "Downloaded by", ENGINE_LABEL[shown.engine]),
        fact(h, "Takes", shown.media === null ? null : mediaWords(shown.media)),
        fact(h, "Added", source === null ? added : `${added}, ${source}`),
        h.div
          .key("address")
          .class("col-span-full min-w-0")
          .children(
            h.dt.class("text-xs text-slate-500 dark:text-slate-400").children("Address"),
            h.dd.class("mt-0.5 font-mono text-xs wrap-anywhere").children(shown.url),
          ),
      );
  };

  return modalDialog(h, {
    titleId,
    title: "Download details",
    open: open !== null,
    onClose: close,
    className: "details-dialog",
  }).children(
    open === null
      ? null
      : job === undefined
        ? h.p.class(`mt-3 ${HINT}`).children("This download is no longer in the list.")
        : [
            h.p
              .key("name")
              .class("marquee mt-2 font-medium")
              .attrs({ title: jobName(job), "data-moving": "" })
              .children(scrollingName(h, jobName(job))),
            h.p.key("state").class("mt-2").children(statusLabel(h, job.state)),
            job.error === null
              ? null
              : Notice(h, job.state === "failed" ? "danger" : "warning", { className: "mt-3" })
                  .key("error")
                  .children(job.error),
            facts(job).key("facts"),
            h.section
              .key("log")
              .class("mt-5")
              .children(
                h.h2.class("text-sm font-semibold").attr("id", logId).children("Log, newest first"),
                logBody(h, context.log, logId),
              ),
          ],
    dialogActions(h).children(
      job === undefined
        ? null
        : button(h, {
            kind: "icon-text",
            key: "details-copy",
            label: "Copy link",
            icon: "link",
            onClick: DownloadsMessage.ClickedCopyLink({ url: job.url, name: jobName(job) }),
          }),
      button(h, { kind: "text", tone: "primary", label: "Done", onClick: close }),
    ),
  );
};
