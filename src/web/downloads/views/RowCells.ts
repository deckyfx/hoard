/** The cells of a job's row that only show: its state, its bar and numbers, and where it comes from. */
import type { Job, JobState } from "../../../domain/Job.ts";
import { icon, type IconName } from "../../../ui/icons.ts";
import { meter, percentOf } from "../../../ui/Meter.ts";
import { formatBytes, formatEta, formatSpeed } from "../../shared/format.ts";
import { jobHost, STATE_LABEL } from "../../shared/parts.ts";
import type { H } from "../components/model.ts";

/** Each state's icon and colour, so the column reads by shape, colour and word. */
const STATE_LOOK: Readonly<
  Record<JobState, { readonly icon: IconName; readonly tone: string; readonly spin?: boolean }>
> = {
  queued: { icon: "queued", tone: "text-slate-500 dark:text-slate-400" },
  resolving: { icon: "loading", tone: "text-sky-700 dark:text-sky-300", spin: true },
  downloading: { icon: "downloading", tone: "text-emerald-700 dark:text-emerald-400" },
  "post-processing": { icon: "loading", tone: "text-sky-700 dark:text-sky-300", spin: true },
  done: { icon: "done", tone: "text-emerald-700 dark:text-emerald-400" },
  failed: { icon: "failed", tone: "text-red-700 dark:text-red-400" },
  paused: { icon: "paused", tone: "text-amber-700 dark:text-amber-400" },
};

/** An en dash for a number that doesn't apply, hidden from screen readers with words instead. */
export const none = (h: H, words: string) =>
  h.span.children(
    h.span.class("text-slate-400 dark:text-slate-600").attr("aria-hidden", "true").children("–"),
    h.span.class("sr-only").children(words),
  );

/** The state as an icon and a word; `place` is a card's place in the queue, a table's has a column. */
export const statusLabel = (h: H, state: JobState, place: number | null = null) => {
  const look = STATE_LOOK[state];
  return h.span
    .class(`inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap ${look.tone}`)
    .children(
      icon(h, look.icon, { size: "size-4", spin: look.spin ?? false }),
      STATE_LABEL[state],
      place === null
        ? null
        : h.span.class("queue-place font-normal tabular-nums").children(`· number ${place}`),
    );
};

/** The bar and its numbers. */
export const progressCell = (h: H, job: Job, name: string) => {
  const percent = percentOf(job);
  const moving = job.state === "downloading";
  // Nothing to say before the first byte of a file of unknown size.
  const amount =
    job.sizeBytes === null
      ? job.doneBytes === 0
        ? ""
        : formatBytes(job.doneBytes)
      : `${formatBytes(job.doneBytes)} of ${formatBytes(job.sizeBytes)}`;
  const eta = moving ? formatEta(job.sizeBytes, job.doneBytes, job.speedBps) : null;
  // A job that hasn't started has nothing to say beside its empty bar.
  const quiet = percent === null && !moving && amount === "";
  return h.div.class("progress-cell min-w-0 space-y-1.5").children(
    quiet
      ? null
      : h.p
          .class(
            "progress-numbers flex justify-between gap-2 text-xs text-slate-500 tabular-nums dark:text-slate-400",
          )
          .children(
            h.span
              .class("font-medium text-slate-700 dark:text-slate-200")
              .class("whitespace-nowrap")
              .attr("data-empty", percent === null && !moving ? "" : undefined)
              .children(percent === null ? (moving ? "Unknown size" : "–") : `${percent}%`),
            h.span.class("truncate").children(amount),
            // A card has no speed or time-left columns: they follow the numbers under the bar.
            moving
              ? h.span
                  .class("progress-rate")
                  .children(
                    eta === null
                      ? formatSpeed(job.speedBps)
                      : `${formatSpeed(job.speedBps)} · ${eta} left`,
                  )
              : null,
          ),
    meter(h, { label: `Progress of ${name}`, percent, state: job.state, thin: true }),
  );
};

/**
 * Where a job comes from, in one run of text cut once at its end:
 * host · who added it · tags, then a failed job's error in the danger colour.
 * The whole line is its tooltip.
 */
export const metaLine = (h: H, job: Job, source: string | null, failed: boolean) => {
  const host = jobHost(job);
  const tags = job.tags.length === 0 ? null : job.tags.map((tag) => `#${tag}`).join(", ");
  const words = [host, source, tags, failed ? job.error : null].filter(
    (part): part is string => part !== null,
  );
  const segments = [
    h.span.key("host").children(host),
    source === null ? null : h.span.key("source").children(source),
    job.tags.length === 0
      ? null
      : h.span
          .key("tags")
          .children(
            job.tags.flatMap((tag, index) => [
              index === 0 ? null : ", ",
              h.span.key(tag).class("tag").children(tag),
            ]),
          ),
    failed ? h.span.key("error").class("text-red-700 dark:text-red-400").children(job.error) : null,
  ].filter((segment) => segment !== null);
  return h.p
    .class("meta")
    .attr("title", words.join(" · "))
    .children(
      segments.flatMap((segment, index) => [
        index === 0 ? null : h.span.key(`sep:${index}`).class("sep").children(" · "),
        segment,
      ]),
    );
};
