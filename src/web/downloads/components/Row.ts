/** One job as a table row: tick box, file tile, name and origin, numbers and actions. */
import type { Job, JobState } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon, type IconName } from "../../../ui/icons.ts";
import { fileKind, KIND_LOOK } from "../../shared/fileKind.ts";
import {
  formatAdded,
  formatBytes,
  formatDateTime,
  formatEta,
  formatSpeed,
} from "../../shared/format.ts";
import { menu } from "../../shared/Menu.ts";
import { jobHost, jobName, STATE_LABEL } from "../../shared/parts.ts";
import { allows, hasProgress, percentOf } from "../list.ts";
import { DownloadsMessage, type H } from "./model.ts";

/** What a row needs besides its job. */
export interface RowContext {
  readonly source: string | null;
  readonly now: number;
  readonly selected: boolean;
  /** A pause or resume of this job is in flight. */
  readonly busy: boolean;
  readonly menuOpen: boolean;
  readonly highlighted: boolean;
  /** A phone outside selection mode: no tick box, and a long press enters the mode. */
  readonly checkless: boolean;
  /** A phone: the card listens for a long press. */
  readonly holdable: boolean;
  /** This card is held down right now. */
  readonly pressing: boolean;
}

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
  cancelled: { icon: "cancelled", tone: "text-slate-500 dark:text-slate-400" },
};

/** An en dash for a number that doesn't apply, hidden from screen readers with words instead. */
const none = (h: H, words: string) =>
  h.span.children(
    h.span.class("text-slate-400 dark:text-slate-600").attr("aria-hidden", "true").children("–"),
    h.span.class("sr-only").children(words),
  );

/** The state as an icon and a word. */
export const statusLabel = (h: H, state: JobState) => {
  const look = STATE_LOOK[state];
  return h.span
    .class(`inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap ${look.tone}`)
    .children(icon(h, look.icon, { size: "size-4", spin: look.spin ?? false }), STATE_LABEL[state]);
};

/** The bar and its numbers. */
const progress = (h: H, job: Job, name: string) => {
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
    // Without a value the bar moves, which only fits a transfer of unknown size.
    // The host writes `value` as a property, and clearing it leaves 0, so the
    // moving bar is its own element, made without one.
    percent === null && moving
      ? h.progress
          .key("moving")
          .class("meter meter-thin")
          .attrs({ "aria-label": `Progress of ${name}`, max: "100", "data-state": job.state })
      : h.progress
          .key("still")
          .class("meter meter-thin")
          .attrs({
            "aria-label": `Progress of ${name}`,
            max: "100",
            value: String(percent ?? 0),
            "data-state": job.state,
          }),
  );
};

/** The state's main action, shown on hover or focus: pause or resume. */
const mainAction = (h: H, job: Job, name: string, busy: boolean) => {
  const resume = allows("resume", job.state);
  if (!resume && !allows("pause", job.state)) return null;
  return button(h, {
    kind: "icon",
    ghost: true,
    // Per job: the tooltip id is derived from the key, and every row has this button.
    key: `${resume ? "resume" : "pause"}:${job.id}`,
    label: `${resume ? "Resume" : "Pause"} ${name}`,
    icon: resume ? "resume" : "pause",
    tone: resume ? "primary" : "neutral",
    busy,
    className: "row-action",
    onClick: DownloadsMessage.ClickedControl({ id: job.id, action: resume ? "resume" : "pause" }),
  });
};

/** The "⋯" menu: pause or resume, copy the link, cancel. */
const rowMenu = (h: H, job: Job, name: string, open: boolean) =>
  menu(h, {
    id: `row:${job.id}`,
    open,
    onToggle: (isOpen) => DownloadsMessage.ToggledMenu({ id: job.id, open: isOpen }),
    trigger: { kind: "icon", ghost: true, label: `More actions for ${name}`, icon: "more" },
    heading: name,
    items: [
      ...(allows("pause", job.state)
        ? [
            {
              label: "Pause",
              icon: "pause" as const,
              onClick: DownloadsMessage.ClickedControl({ id: job.id, action: "pause" }),
            },
          ]
        : []),
      ...(allows("resume", job.state)
        ? [
            {
              label: "Resume",
              icon: "resume" as const,
              onClick: DownloadsMessage.ClickedControl({ id: job.id, action: "resume" }),
            },
          ]
        : []),
      {
        label: "Copy link",
        icon: "link" as const,
        onClick: DownloadsMessage.ClickedCopyLink({ url: job.url, name }),
      },
      ...(allows("cancel", job.state)
        ? [
            {
              label: "Cancel",
              icon: "cancel" as const,
              tone: "danger" as const,
              separated: true,
              onClick: DownloadsMessage.ClickedCancel({ id: job.id, name }),
            },
          ]
        : []),
    ],
  });

/**
 * Where a job comes from, in one run of text cut once at its end:
 * host · who added it · tags, then a failed job's error in the danger colour.
 * The whole line is its tooltip.
 */
const metaLine = (h: H, job: Job, source: string | null, failed: boolean) => {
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

/**
 * A cell of controls (tick box, Pause or Resume, the menu and its popover).
 * The host gives a pointer event to the innermost element with a handler, so
 * a press here stops at this cell and never starts the card's long press:
 * holding a button only presses the button.
 */
const controls = <C extends { on: (event: "pointerdown", handler: () => undefined) => C }>(
  cell: C,
  holdable: boolean,
): C => (holdable ? cell.on("pointerdown", () => undefined) : cell);

/** One row, keyed by the job's id, so a poll changes only what moved. */
export const jobRow = (h: H, job: Job, context: RowContext) => {
  const name = jobName(job);
  const kind = KIND_LOOK[fileKind(name)];
  const moving = job.state === "downloading";
  const eta = moving ? formatEta(job.sizeBytes, job.doneBytes, job.speedBps) : null;
  const nameId = h.id("job", job.id);
  const failed = job.state === "failed" && job.error !== null;

  const row = h.tr.key(job.id).attrs({
    "aria-labelledby": nameId,
    "data-id": job.id,
    "data-selected": context.selected ? "" : undefined,
    "data-new": context.highlighted ? "" : undefined,
    "data-pressing": context.pressing ? "" : undefined,
    "data-state": job.state,
    // A card without a bar folds its state, size and date into one row.
    "data-progress":
      hasProgress(job) &&
      !(job.state === "failed" || job.state === "cancelled" || job.state === "done")
        ? "bar"
        : "none",
  });
  // On a phone a card held for half a second starts selection mode with it.
  // Moving, lifting or leaving cancels; the browser's own long-press menu is kept away.
  const held = context.holdable
    ? row
        .on("pointerdown", ({ x, y }) => DownloadsMessage.PressedCard({ id: job.id, x, y }))
        .on("pointerup", DownloadsMessage.ReleasedCard())
        .on("pointercancel", DownloadsMessage.ReleasedCard())
        .on("pointerleave", DownloadsMessage.ReleasedCard())
        .on("contextmenu", DownloadsMessage.OpenedContextMenu(), { preventDefault: true })
    : row;
  const tracked = context.pressing
    ? held.on("pointermove", ({ x, y }) => DownloadsMessage.MovedPointer({ x, y }))
    : held;
  return tracked.children(
    // The label around the box is the touch target, 44 px on touch screens.
    context.checkless
      ? null
      : controls(h.td.class("c-check"), context.holdable).children(
          h.label.class("check-target").children(
            h.input
              .class("check")
              .attrs({ type: "checkbox", "aria-label": `Select ${name}` })
              .checked(context.selected)
              .on("change", ({ checked }) => DownloadsMessage.ToggledRow({ id: job.id, checked })),
          ),
        ),
    h.td.class("c-tile").children(
      h.span
        .class(`file-tile ring-1 ring-inset ${kind.tint}`)
        .attrs({ role: "img", "aria-label": kind.label, title: kind.label })
        .children(icon(h, kind.icon, { size: "size-4.5" })),
    ),
    h.td
      .class("c-name")
      .children(
        h.p
          .class(
            "job-name truncate text-[0.9375rem] font-medium text-slate-900 dark:text-slate-100",
          )
          .attrs({ id: nameId, title: name })
          .children(name),
        metaLine(h, job, context.source, failed),
      ),
    h.td
      .class("c-size")
      .attr("data-empty", job.sizeBytes === null ? "" : undefined)
      .children(job.sizeBytes === null ? none(h, "Unknown size") : formatBytes(job.sizeBytes)),
    h.td.class("c-status").children(statusLabel(h, job.state)),
    h.td
      .class("c-progress")
      .children(hasProgress(job) ? progress(h, job, name) : none(h, "Not started")),
    h.td.class("c-speed").children(moving ? formatSpeed(job.speedBps) : none(h, "Not moving")),
    h.td.class("c-eta").children(eta === null ? none(h, "Unknown") : eta),
    h.td
      .class("c-added")
      .children(
        h.time
          .attrs({ datetime: job.createdAt, title: formatDateTime(job.createdAt) })
          .children(formatAdded(job.createdAt, context.now)),
      ),
    controls(h.td.class("c-actions"), context.holdable).children(
      h.div
        .class("flex items-center justify-end gap-0.5")
        .children(mainAction(h, job, name, context.busy), rowMenu(h, job, name, context.menuOpen)),
    ),
  );
};

/** A row of grey bars while the first list loads. */
export const skeletonRow = (h: H, index: number) =>
  h.tr
    .key(`skeleton:${index}`)
    .children(
      h.td.class("c-check").children(h.span.class("bone size-4 rounded")),
      h.td.class("c-tile").children(h.span.class("bone file-tile")),
      h.td
        .class("c-name")
        .children(
          h.span.class("bone block h-3.5 rounded").style({ width: `${55 + ((index * 17) % 35)}%` }),
          h.span.class("bone mt-2 block h-3 w-2/5 rounded"),
        ),
      h.td.class("c-size").children(h.span.class("bone ml-auto block h-3 w-12 rounded")),
      h.td.class("c-status").children(h.span.class("bone block h-3 w-20 rounded")),
      h.td.class("c-progress").children(h.span.class("bone block h-1.5 w-full rounded-full")),
      h.td.class("c-speed").children(h.span.class("bone ml-auto block h-3 w-10 rounded")),
      h.td.class("c-eta").children(h.span.class("bone ml-auto block h-3 w-10 rounded")),
      h.td.class("c-added").children(h.span.class("bone ml-auto block h-3 w-12 rounded")),
      h.td.class("c-actions"),
    );
