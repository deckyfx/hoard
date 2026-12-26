/** One job as a table row: tick box, file tile, name and origin, numbers and actions. */
import type { Category } from "../../../domain/Category.ts";
import type { Job } from "../../../domain/Job.ts";
import { CATEGORY_LOOK } from "../../../ui/categoryLook.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon, type IconName } from "../../../ui/icons.ts";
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
import { scrollingName } from "./JobName.ts";
import { metaLine, none, progressCell, statusLabel } from "./RowCells.ts";

/** What a row needs besides its job. */
export interface RowContext {
  readonly source: string | null;
  /** The job's category; `null` until they have loaded. */
  readonly category: Category | null;
  readonly now: number;
  readonly selected: boolean;
  /** A pause, resume or removal of this job is in flight. */
  readonly busy: boolean;
  readonly menuOpen: boolean;
  readonly highlighted: boolean;
  /** A phone outside selection mode: no tick box, and a long press enters the mode. */
  readonly checkless: boolean;
  /** A phone: the card listens for a long press. */
  readonly holdable: boolean;
  /** This card is held down right now. */
  readonly pressing: boolean;
  /** A waiting job's place in the queue; `null` for any other. */
  readonly queue: QueuePlace | null;
  /** The table has the Queue column. */
  readonly queueColumn: boolean;
}

/** A waiting job's place, and what a drag does to it. */
interface QueuePlace {
  /** 1 for the next to start. */
  readonly place: number;
  readonly of: number;
  /** The rows are in the queue's order, so it can be dragged and moved by one. */
  readonly ordered: boolean;
  /** It is the one being dragged. */
  readonly dragged: boolean;
  /** The dragged job would land on this side of it. */
  readonly drop: "before" | "after" | null;
}

/** The drag type of a waiting job, so nothing else can be dropped on a row. */
export const QUEUE_DRAG = "application/x-hoard-job";

/** The moves a waiting job's menu offers: up and down only in the queue's order. */
const queueItems = (id: string, queue: QueuePlace | null) => {
  if (queue === null) return [];
  const step = (label: string, glyph: IconName, to: "top" | "up" | "down", end: boolean) => ({
    label,
    icon: glyph,
    disabled: end,
    onClick: DownloadsMessage.ClickedMove({ id, step: to }),
  });
  return [
    { ...step("Move to top", "moveTop", "top", queue.place === 1), separated: true },
    ...(queue.ordered
      ? [
          step("Move up", "moveUp", "up", queue.place === 1),
          step("Move down", "moveDown", "down", queue.place === queue.of),
        ]
      : []),
  ];
};

/**
 * The Queue column's cell: a waiting job's number, and the handle it is dragged
 * by. The handle is for a mouse; the menu's moves do the same for the keyboard
 * and touch, so assistive technology is not told of it.
 */
const queueCell = (h: H, job: Job, queue: QueuePlace | null) =>
  h.td.class("c-queue").children(
    queue === null
      ? none(h, "Not waiting")
      : h.span.class("queue-cell").children(
          h.span.class("queue-number").children(String(queue.place)),
          queue.ordered
            ? h.span
                .class("queue-handle")
                .attrs({ "aria-hidden": "true", title: "Drag to change the order" })
                .draggable({ [QUEUE_DRAG]: job.id }, { effectAllowed: "move" })
                .on("dragstart", DownloadsMessage.StartedDrag({ id: job.id }))
                .on("dragend", DownloadsMessage.EndedDrag())
                .children(icon(h, "drag", { size: "size-4" }))
            : null,
        ),
  );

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

/** The "⋯" menu: pause or resume, a waiting job's moves, its details, copy the link, change the category, remove. */
const rowMenu = (h: H, job: Job, name: string, open: boolean, queue: QueuePlace | null) =>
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
      ...queueItems(job.id, queue),
      {
        label: "Details…",
        icon: "about" as const,
        separated: queue !== null,
        onClick: DownloadsMessage.ClickedDetails({ id: job.id }),
      },
      {
        label: "Copy link",
        icon: "link" as const,
        onClick: DownloadsMessage.ClickedCopyLink({ url: job.url, name }),
      },
      {
        label: "Category…",
        icon: "categories" as const,
        onClick: DownloadsMessage.ClickedCategory({ id: job.id }),
      },
      {
        label: "Remove…",
        icon: "remove" as const,
        tone: "danger" as const,
        separated: true,
        onClick: DownloadsMessage.ClickedRemove({ id: job.id }),
      },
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

/** The name's look, as a button that opens the details or as plain text. */
const NAME = "job-name marquee text-[0.9375rem] font-medium text-slate-900 dark:text-slate-100";

/** One row, keyed by the job's id, so a poll changes only what moved. */
export const jobRow = (h: H, job: Job, context: RowContext) => {
  const name = jobName(job);
  const kind = CATEGORY_LOOK[context.category?.icon ?? "file"];
  const kindName = context.category?.name ?? "File";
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
    "data-dragged": context.queue?.dragged === true ? "" : undefined,
    "data-drop": context.queue?.drop ?? undefined,
    // A card without a bar folds its state, size and date into one row.
    "data-progress":
      hasProgress(job) && !(job.state === "failed" || job.state === "done") ? "bar" : "none",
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
  const { queue } = context;
  // In the queue's order a waiting row takes another one's drop.
  const target =
    queue?.ordered === true
      ? tracked
          .dropTarget({ accepts: [QUEUE_DRAG], dropEffect: "move" })
          .on("dragenter", DownloadsMessage.DraggedOver({ id: job.id }))
          .on("dragleave", DownloadsMessage.DraggedOut({ id: job.id }))
          .on("drop", ({ data }) =>
            DownloadsMessage.DroppedOn({ id: data[QUEUE_DRAG] ?? "", over: job.id }),
          )
      : tracked;
  return target.children(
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
    context.queueColumn ? queueCell(h, job, queue) : null,
    h.td.class("c-tile").children(
      h.span
        .class(`file-tile ring-1 ring-inset ${kind.tint}`)
        .attrs({ role: "img", "aria-label": kindName, title: kindName })
        .children(icon(h, kind.icon, { size: "size-4.5" })),
    ),
    h.td.class("c-name").children(
      // A phone's card is held to select it, so there the name is no button: the menu has Details.
      context.holdable
        ? h.p.class(NAME).attrs({ id: nameId, title: name }).children(scrollingName(h, name))
        : h.button
            .class(NAME)
            .attrs({ id: nameId, title: name, type: "button", "aria-haspopup": "dialog" })
            .on("click", DownloadsMessage.ClickedDetails({ id: job.id }))
            .children(scrollingName(h, name)),
      metaLine(h, job, context.source, failed),
    ),
    h.td
      .class("c-size")
      .attr("data-empty", job.sizeBytes === null ? "" : undefined)
      .children(job.sizeBytes === null ? none(h, "Unknown size") : formatBytes(job.sizeBytes)),
    h.td
      .class("c-status")
      .children(
        statusLabel(h, job.state, context.queueColumn ? (context.queue?.place ?? null) : null),
      ),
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
        .children(
          mainAction(h, job, name, context.busy),
          rowMenu(h, job, name, context.menuOpen, context.queue),
        ),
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
