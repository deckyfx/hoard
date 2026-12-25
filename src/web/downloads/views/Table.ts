/**
 * The downloads table: a real `<table>` with a sticky head, sortable columns
 * and a tick box per row, and the states around it: loading, empty, no match.
 */
import type { Option } from "effect";

import type { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import type { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon, type IconName } from "../../../ui/icons.ts";
import type { DownloadsRoute } from "../../routes.ts";
import { DownloadsMessage, type H, type Model } from "../components/model.ts";
import { sourceLabel } from "../list.ts";
import { type SortKey, sortOf } from "../sort.ts";
import { queueOf } from "../../../domain/queue.ts";
import type { ListFacts } from "./ListBody.ts";
import { jobRow, skeletonRow } from "./Row.ts";

/** A column of the table. `sort` makes its head a button. */
interface Column {
  readonly key: string;
  readonly label: string;
  readonly sort?: SortKey;
  /** Read by screen readers only; the head shows nothing. */
  readonly hidden?: boolean;
}

/** The Unfinished view's first column: each waiting download's number, and its handle. */
const QUEUE_COLUMN: Column = { key: "queue", label: "Queue", sort: "queue" };

const COLUMNS: ReadonlyArray<Column> = [
  { key: "tile", label: "Type", hidden: true },
  { key: "name", label: "Name", sort: "name" },
  { key: "size", label: "Size", sort: "size" },
  { key: "status", label: "Status", sort: "status" },
  { key: "progress", label: "Progress" },
  { key: "speed", label: "Speed" },
  { key: "eta", label: "Time left" },
  { key: "added", label: "Added", sort: "added" },
  { key: "actions", label: "Actions", hidden: true },
];

/** The head of a sortable column: a button, with `aria-sort` on the cell while it sorts. */
const sortableHead = (h: H, column: Column & { readonly sort: SortKey }, route: DownloadsRoute) => {
  const { sort, dir } = sortOf(route.search);
  const active = sort === column.sort;
  const glyph: IconName = !active ? "sortable" : dir === "asc" ? "sortAscending" : "sortDescending";
  return h.th
    .key(column.key)
    .class(`c-${column.key}`)
    .attrs({
      scope: "col",
      "aria-sort": active ? (dir === "asc" ? "ascending" : "descending") : undefined,
    })
    .children(
      h.button
        .class("sort-button")
        .attrs({ type: "button", "aria-description": "Sortable" })
        .on("click", DownloadsMessage.ClickedSort({ key: column.sort }))
        .children(
          column.label,
          h.span
            .class(active ? "sort-icon is-active" : "sort-icon")
            .children(icon(h, glyph, { size: "size-3.5" })),
        ),
    );
};

/** The tick box that selects every shown row: checked, unchecked or mixed. */
const selectAll = (h: H, shown: ReadonlyArray<Job>, selected: ReadonlySet<string>) => {
  const ticked = shown.filter((job) => selected.has(job.id)).length;
  const all = shown.length > 0 && ticked === shown.length;
  const mixed = ticked > 0 && !all;
  return h.input
    .class("check")
    .attrs({
      type: "checkbox",
      "aria-label": "Select all shown downloads",
      // The property is the live state; the attribute lets tests and styles see it too.
      "data-mixed": mixed ? "" : undefined,
    })
    .checked(all)
    .prop("indeterminate", mixed)
    .on("change", () =>
      DownloadsMessage.ToggledAll({ ids: shown.map((job) => job.id), checked: !all }),
    );
};

/** The table and its rows. */
export const jobTable = (
  h: H,
  { shown, all, info, categories }: Pick<ListFacts, "shown" | "all" | "info" | "categories">,
  model: Model,
  route: DownloadsRoute,
  /** The API keys; none until they have loaded. */
  keys: Option.Option<ReadonlyArray<ApiKeyInfo>>,
  busy: (id: string) => boolean,
) => {
  const selected = new Set(model.selected);
  const captionId = h.id("jobs-caption");
  const unfinished = route.search.view === "unfinished";
  const columns = unfinished ? [QUEUE_COLUMN, ...COLUMNS] : COLUMNS;
  // Numbered among all that wait, not only those a search shows.
  const waiting = queueOf(all).map((job) => job.id);
  const inOrder = sortOf(route.search).sort === "queue";
  const dragged = model.dragging === null ? -1 : waiting.indexOf(model.dragging.id);
  /** Where a drop on the job would put the dragged one: after it from above, before it from below. */
  const dropSide = (id: string) =>
    dragged === -1 || model.dragging?.over !== id || model.dragging.id === id
      ? null
      : dragged < waiting.indexOf(id)
        ? "after"
        : "before";
  return h.table
    .class("data-table jobs", model.compact && !model.selecting && "is-checkless")
    .attr("aria-labelledby", captionId)
    .children(
      h.caption.class("sr-only").attr("id", captionId).children(info.title),
      h.thead.children(
        h.tr.children(
          h.th
            .key("check")
            .class("c-check")
            .attr("scope", "col")
            .children(h.label.class("check-target").children(selectAll(h, shown, selected))),
          columns.map((column) =>
            column.sort === undefined
              ? h.th
                  .key(column.key)
                  .class(`c-${column.key}`)
                  .attr("scope", "col")
                  .children(
                    column.hidden ? h.span.class("sr-only").children(column.label) : column.label,
                  )
              : sortableHead(h, { ...column, sort: column.sort }, route),
          ),
        ),
      ),
      h.tbody.children(
        shown.map((job) =>
          jobRow(h, job, {
            source: sourceLabel(job, keys),
            category: categories?.find(({ id }) => id === job.category) ?? null,
            now: model.now,
            selected: selected.has(job.id),
            busy: busy(job.id),
            menuOpen: model.menuFor === job.id,
            highlighted: model.highlight === job.id,
            checkless: model.compact && !model.selecting,
            holdable: model.compact,
            pressing: model.pressing?.id === job.id,
            queue:
              job.state === "queued"
                ? {
                    place: waiting.indexOf(job.id) + 1,
                    of: waiting.length,
                    // Up and down mean something only while the rows are in the queue's order.
                    ordered: inOrder,
                    dragged: model.dragging?.id === job.id,
                    drop: dropSide(job.id),
                  }
                : null,
            queueColumn: unfinished,
          }),
        ),
      ),
    );
};

/** Grey rows while the first list loads, hidden from assistive technology. */
export const skeletonTable = (h: H) =>
  h.table
    .class("data-table jobs skeleton")
    .attrs({ "aria-busy": "true", "aria-hidden": "true", inert: "" })
    .children(
      h.thead.children(
        h.tr.children(
          h.th.class("c-check"),
          COLUMNS.map((column) =>
            h.th
              .key(column.key)
              .class(`c-${column.key}`)
              .children(column.hidden ? "" : column.label),
          ),
        ),
      ),
      h.tbody.children(Array.from({ length: 8 }, (_, index) => skeletonRow(h, index))),
    );

/** A centred message in place of the table, with an action under it. */
export const emptyState = (
  h: H,
  glyph: IconName,
  title: string,
  hint: string,
  action: "add" | "clear" | null,
) =>
  h.div.class("empty-state").children(
    h.span.class("empty-icon").children(icon(h, glyph, { size: "size-6" })),
    h.p.class("text-base font-semibold text-slate-900 dark:text-slate-100").children(title),
    h.p.class("max-w-sm text-sm text-slate-500 dark:text-slate-400").children(hint),
    action === "add"
      ? button(h, {
          kind: "icon-text",
          tone: "primary",
          label: "Add URL",
          icon: "add",
          className: "mt-2",
          onClick: DownloadsMessage.ClickedAdd(),
        })
      : action === "clear"
        ? button(h, {
            kind: "text",
            label: "Clear search",
            className: "mt-2",
            onClick: DownloadsMessage.ClearedQuery(),
          })
        : null,
  );
