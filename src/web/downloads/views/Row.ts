/** One job as a table row: tick box, file tile, name and origin, numbers and actions. */
import type { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { fileKind, KIND_LOOK } from "../../shared/fileKind.ts";
import {
  formatAdded,
  formatBytes,
  formatDateTime,
  formatEta,
  formatSpeed,
} from "../../shared/format.ts";
import { menu } from "../../shared/Menu.ts";
import { jobName } from "../../shared/parts.ts";
import { DownloadsMessage, type H } from "../components/model.ts";
import { allows, hasProgress } from "../list.ts";
import { metaLine, none, progressCell, statusLabel } from "./RowCells.ts";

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
      .children(hasProgress(job) ? progressCell(h, job, name) : none(h, "Not started")),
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
