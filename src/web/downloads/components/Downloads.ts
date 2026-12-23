import { Clock, Effect, Layer, Option, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, Subscription } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { type Job, LIMITS } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { ListKeys } from "../../keys/queries/ListKeys.ts";
import { KeysApi } from "../../keys/services/KeysApi.ts";
import { AppRoute, DownloadsRoute } from "../../routes.ts";
import { Clipboard } from "../../shared/CopyButton.ts";
import { formatClock } from "../../shared/format.ts";
import { brandMark, dialogTitle, failure, jobName } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { DIALOG, FAILURE, SUCCESS, WARNING } from "../../shared/styles.ts";
import { panel, PHONE, searchField, statusBar, topBar, viewHeader } from "../../shell/Panel.ts";
import { menu } from "../../shared/Menu.ts";
import {
  countByView,
  FIRST_DIRECTION,
  SORT_LABEL,
  SortDirection,
  SortKey,
  sortAnnouncement,
  inView,
  matchesSearch,
  nextSort,
  parseTags,
  plural,
  sortJobs,
  summarize,
  viewInfo,
} from "../list.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { addDialog, AddFormRef } from "./AddDialog.ts";
import {
  batchReport,
  bulkActions,
  expireBatch,
  REPORT_NAMES,
  eligible,
  recordResult,
  refreshButton,
  selectionBar,
} from "./BulkActions.ts";
import {
  Action,
  AddValidation,
  DownloadsEvents,
  DownloadsMessage,
  type H,
  BatchDeadline,
  failedOutcome,
  Model,
  Notice,
  type Outcome,
} from "./model.ts";
import { emptyState, jobTable, skeletonTable } from "./Table.ts";

export { AddValidation, DownloadsEvents, DownloadsMessage } from "./model.ts";

/** Adds a download. The list refetches after it. */
export class AddJob extends Command.Service<AddJob>()("downloads/AddJob", {
  args: { url: Schema.String, fileName: Schema.String, tags: Schema.Array(Schema.String) },
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return (input) =>
        api.create(input).pipe(
          Effect.match({
            onSuccess: (job) => DownloadsMessage.SucceededAddJob({ job }),
            onFailure: ({ status, reason }) => DownloadsMessage.FailedAddJob({ status, reason }),
          }),
        );
    }),
  );
}

/** Pauses, resumes or cancels a job. The list refetches after it. */
export class ControlJob extends Command.Service<ControlJob>()("downloads/ControlJob", {
  args: { id: Schema.String, action: Action, batch: Schema.NullOr(Schema.Finite) },
  group: ["id"],
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, action, batch }) =>
        api.control(id, action).pipe(
          Effect.match({
            onSuccess: () => DownloadsMessage.SucceededControlJob({ id, batch }),
            onFailure: ({ status, reason }) =>
              DownloadsMessage.FailedControlJob({ id, batch, status, reason }),
          }),
        );
    }),
  );
}

/** Asks the server for the list now, without waiting for the next poll. */
export class RefreshJobs extends Command.Service<RefreshJobs>()("downloads/RefreshJobs", {
  invalidates: () => [ListJobs],
}) {
  /** Nothing to run: the invalidation is the work. */
  static readonly layer = this.toLayer(() => Effect.void);
}

/** How long a card is held before it counts as a long press. */
export const HOLD = "500 millis";

/** How far a finger may drift, in CSS pixels, and still hold a card. */
const DRIFT = 10;

/** Waits out a press; its result says the card was held, which `update` checks against the press. */
export class HoldTimer extends Command.Service<HoldTimer>()("downloads/HoldTimer", {
  args: { token: Schema.Finite },
  success: DownloadsMessage,
}) {
  /** A sleep on the runtime's clock. */
  static readonly layer = this.toLayer(({ token }) =>
    Effect.sleep(HOLD).pipe(Effect.as(DownloadsMessage.HeldCard({ token }))),
  );
}

/** Copies a job's address. */
export class CopyLink extends Command.Service<CopyLink>()("downloads/CopyLink", {
  args: { url: Schema.String, name: Schema.String },
  success: DownloadsMessage,
}) {
  /** Runs through the {@link Clipboard} the entry module provides. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const clipboard = yield* Clipboard;
      return ({ url, name }) =>
        clipboard.write(url).pipe(
          Effect.match({
            onSuccess: () => DownloadsMessage.CopiedLink({ name }),
            onFailure: () => DownloadsMessage.FailedCopyLink(),
          }),
        );
    }),
  );
}

/**
 * The Add control shown in this layout: the top bar's Add URL, or a phone's
 * floating button. Focus goes back to it when the add dialog closes, since
 * the floating button is gone while the dialog is open.
 */
const AddButtonRef = Html.ref("AddButton", "button");

/** Focuses the Add control, once the dialog that hid it has closed. */
const focusAdd = HtmlCommand.focus(AddButtonRef, () => DownloadsMessage.FocusedAdd());

/** The search field, for the `/` and Ctrl+K shortcuts. */
const SearchRef = Html.ref("Search", "input");

const blank = AddValidation.init({ url: "", fileName: "", tags: "" });

/** Replaces the address's search part, reporting nothing back. */
const patch = (
  route: DownloadsRoute,
  search: Partial<{
    -readonly [K in keyof DownloadsRoute["search"]]: DownloadsRoute["search"][K] | undefined;
  }>,
) => Router.patchSearch(AppRoute, route, search).pipe(Command.asNoop);

/** The question before a cancel, for one download or several. */
const cancelDialog = (h: H, confirming: Model["confirming"]) => {
  const count = confirming?.ids.length ?? 0;
  const many = count > 1;
  return h.dialog
    .class(DIALOG)
    .attr("aria-labelledby", h.id("cancel-title"))
    .modal(confirming !== null)
    .on("cancel", DownloadsMessage.ClosedCancelDialog())
    .on("close", DownloadsMessage.ClosedCancelDialog())
    .children(
      dialogTitle(
        h,
        h.id("cancel-title"),
        many ? `Cancel ${count} downloads?` : "Cancel this download?",
        DownloadsMessage.ClosedCancelDialog(),
      ),
      h.p
        .class("mt-2 text-sm break-words")
        .children(
          confirming === null
            ? null
            : many
              ? "They stop, and their partly downloaded files are deleted. This can't be undone."
              : `${confirming.names[0] ?? ""} stops, and its partly downloaded file is deleted. This can't be undone.`,
        ),
      many && confirming !== null
        ? h.ul
            .class(
              "mt-3 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm text-slate-600 dark:text-slate-300",
            )
            .children(
              confirming.names.map((name, index) =>
                h.li.key(`${index}`).class("break-all").children(name),
              ),
            )
        : null,
      h.div.class("sheet-actions mt-6 flex flex-wrap justify-end gap-2").children(
        // The destructive answer first, so the safe one never moves under the pointer.
        button(h, {
          kind: "icon-text",
          tone: "danger",
          label: many ? "Cancel downloads" : "Cancel download",
          icon: "cancel",
          onClick: DownloadsMessage.ConfirmedCancel(),
        }),
        button(h, {
          kind: "text",
          label: "Keep downloading",
          autofocus: true,
          onClick: DownloadsMessage.ClosedCancelDialog(),
        }),
      ),
    );
};

/**
 * The top bar after the drawer button. Wide: Add URL with its words, the bulk
 * toolbar and the search field. Phone: Add as an icon, Refresh, and search as
 * an icon that opens a field across the bar; bulk actions wait in the
 * selection bar until rows are ticked.
 */
const topBarItems = (h: H, model: Model, ticked: ReadonlyArray<Job>) => {
  const search = searchField(h, {
    label: "Search downloads",
    value: model.query,
    onInput: (value) => DownloadsMessage.ChangedQuery({ value }),
    ref: SearchRef,
  });
  const add = () =>
    button(h, {
      kind: "icon-text",
      tone: "primary",
      key: "add-url",
      ref: AddButtonRef,
      label: "Add URL",
      icon: "add",
      className: "add-url",
      attrs: { "aria-keyshortcuts": "n", "aria-haspopup": "dialog" },
      onClick: DownloadsMessage.ClickedAdd(),
    });
  if (!model.compact) {
    return [
      add(),
      bulkActions(h, ticked, h.isRunning(RefreshJobs), model.batch !== null),
      h.div.class("flex-1"),
      search,
    ];
  }
  if (model.searchOpen || model.query !== "") {
    return [
      h.div.class("search-open").children(search),
      button(h, {
        kind: "icon",
        ghost: true,
        key: "close-search",
        label: "Close search",
        icon: "close",
        onClick: DownloadsMessage.ClosedSearch(),
      }),
    ];
  }
  // A phone: Add is the floating button; the bar keeps the mark, search, Select and Refresh.
  return [
    h.span
      .class("flex min-w-0 flex-1 items-center gap-2")
      .children(
        brandMark(h, "size-7"),
        h.span.class("text-base font-semibold tracking-tight").children("Hoard"),
      ),
    button(h, {
      kind: "icon",
      ghost: true,
      key: "open-search",
      label: "Search downloads",
      icon: "search",
      attrs: { "aria-keyshortcuts": "/ Control+K Meta+K" },
      onClick: DownloadsMessage.ClickedSearch(),
    }),
    button(h, {
      kind: "icon",
      ghost: true,
      key: "select",
      label: "Select",
      icon: "select",
      pressed: model.selecting,
      onClick: DownloadsMessage.ClickedSelect(),
    }),
    refreshButton(h, h.isRunning(RefreshJobs)),
  ];
};

/** The id of the sort control's menu, among the rows' menus. */
const SORT_MENU = "::sort";

/**
 * The card layout's sort control. The cards have no column heads, so the
 * view header gets a Sort button whose menu picks the column and the
 * direction, writing the same address as the heads do. CSS shows it only
 * while the list is cards.
 */
const compactSort = (h: H, model: Model, route: DownloadsRoute) => {
  const { sort, dir } = route.search;
  return h.div.class("compact-sort").children(
    menu(h, {
      id: SORT_MENU,
      open: model.menuFor === SORT_MENU,
      onToggle: (open) => DownloadsMessage.ToggledMenu({ id: SORT_MENU, open }),
      trigger: {
        kind: "icon-text",
        label: `Sort: ${SORT_LABEL[sort]}`,
        icon: dir === "asc" ? "sortAscending" : "sortDescending",
      },
      items: [
        ...SortKey.literals.map((key) => ({
          label: SORT_LABEL[key],
          checked: key === sort,
          onClick: DownloadsMessage.ChoseSort({
            key,
            dir: key === sort ? dir : FIRST_DIRECTION[key],
          }),
        })),
        ...SortDirection.literals.map((each, index) => ({
          label: each === "asc" ? "Ascending" : "Descending",
          checked: each === dir,
          separated: index === 0,
          onClick: DownloadsMessage.ChoseSort({ key: sort, dir: each }),
        })),
      ],
    }),
  );
};

/**
 * A phone's Add: a floating button at the bottom end, above the status bar
 * and the home bar. It steps aside in selection mode and under a dialog.
 */
const addFab = (h: H) =>
  button(h, {
    kind: "icon",
    filled: true,
    tone: "primary",
    key: "add-fab",
    ref: AddButtonRef,
    label: "Add URL",
    icon: "add",
    className: "fab",
    attrs: { "aria-keyshortcuts": "n", "aria-haspopup": "dialog" },
    onClick: DownloadsMessage.ClickedAdd(),
  });

/**
 * The model after one result of a bulk action. Once every target has
 * answered, the batch gives way to its report, which the live region says.
 */
export const withResult = (model: Model, batchId: number, result: typeof Outcome.Type): Model => {
  // Only a reply to this batch's own request fills its slot; any other is not its answer.
  if (model.batch === null || model.batch.id !== batchId) return model;
  const batch = recordResult(model.batch, result);
  if (batch.results.length < batch.targets.length) return { ...model, batch };
  const report = batchReport(batch.action, batch.targets, batch.results);
  return { ...model, batch: null, report, reportOpen: false, announcement: report.text };
};

/** The model once the bulk action in flight stops waiting: its silent targets count as no answer. */
export const expireNow = (model: Model): Model => {
  if (model.batch === null) return model;
  const batch = expireBatch(model.batch);
  const report = batchReport(batch.action, batch.targets, batch.results);
  return { ...model, batch: null, report, reportOpen: false, announcement: report.text };
};

/** The note for a bulk action whose replies this page can no longer follow. */
export const TRACKING_ENDED =
  "Tracking of the last bulk action ended. Check the list for the outcome.";

/**
 * What Back and forward bring back: nothing in flight, no dialog or menu. A
 * bulk action still waiting for answers can't be followed any more, so the
 * page says so instead of guessing its outcome.
 */
export const restoreDownloads = (model: Model): Model => ({
  ...model,
  adding: false,
  addOpen: false,
  confirming: null,
  menuFor: null,
  notice: Notice.Idle(),
  announcement: "",
  pressing: null,
  batch: null,
  trackingEnded: model.trackingEnded || model.batch !== null,
});

/**
 * A bulk action's report: the short text the live region says, and when more
 * failed than it names, a toggle that opens every failed target with how it
 * ended, so each can be found and checked.
 */
const reportBanner = (h: H, report: Model["report"] & object, open: boolean) => {
  const tone = report.tone === "success" ? SUCCESS : report.tone === "partial" ? WARNING : FAILURE;
  const more = report.failures.length > REPORT_NAMES;
  const listId = h.id("report-list");
  return h.div.class("banner").children(
    h.div.class(`${tone} space-y-2`).children(
      h.p.attr("data-report", report.tone).children(report.text),
      more
        ? button(h, {
            kind: "text",
            label: open ? "Show fewer" : `Show all ${report.failures.length}`,
            className: "min-h-8 px-2 py-1 text-sm",
            attrs: { "aria-expanded": open ? "true" : "false", "aria-controls": listId },
            onClick: DownloadsMessage.ToggledReport(),
          })
        : null,
      more && open
        ? h.ul
            .class("report-list")
            .attrs({ id: listId, "aria-label": "Every download that didn't succeed" })
            .children(
              report.failures.map((failure, index) =>
                h.li
                  .key(`${index}`)
                  .children(
                    h.span.class("font-medium").children(failure.name),
                    ` — ${failure.detail}`,
                  ),
              ),
            )
        : null,
    ),
  );
};

/** The downloads page, without its Layers, for tests. */
export const DownloadsNoDeps = Html.component({
  name: "Downloads",
  props: Schema.Struct({ route: DownloadsRoute }),
  model: Model,
  message: DownloadsMessage,
  events: DownloadsEvents,
  queries: {
    jobs: {
      query: ListJobs,
      args: () => ({}),
      onChange: (result) =>
        Option.exists(AsyncResult.error(result), isSignedOut)
          ? DownloadsMessage.LostSession()
          : undefined,
    },
    keys: {
      query: ListKeys,
      args: () => ({}),
      onChange: (result) =>
        Option.exists(AsyncResult.error(result), isSignedOut)
          ? DownloadsMessage.LostSession()
          : undefined,
    },
  },
  restore: restoreDownloads,
}).make({
  init: () => ({
    form: blank,
    adding: false,
    addOpen: false,
    notice: Notice.Idle(),
    selected: [],
    confirming: null,
    batch: null,
    report: null,
    batchCount: 0,
    reportOpen: false,
    trackingEnded: false,
    actionError: null,
    announcement: "",
    menuFor: null,
    query: "",
    highlight: null,
    now: 0,
    compact: false,
    searchOpen: false,
    selecting: false,
    pressing: null,
    pressCount: 0,
  }),
  update: {
    ChangedUrl: ($, { value }) =>
      $.evolve({ form: AddValidation.change("url", value), notice: () => Notice.Idle() }),
    ChangedFileName: ($, { value }) =>
      $.evolve({ form: AddValidation.change("fileName", value), notice: () => Notice.Idle() }),
    ChangedTags: ($, { value }) =>
      $.evolve({ form: AddValidation.change("tags", value), notice: () => Notice.Idle() }),
    LeftField: ($, { name }) => $.evolve({ form: AddValidation.blur(name) }),
    ClickedAdd: ($) => $.evolve({ addOpen: true, notice: () => Notice.Idle() }),
    PressedAdd: ($) => $.evolve({ addOpen: true, notice: () => Notice.Idle() }),
    // Closing keeps what was typed, unless it is being sent.
    ClosedAddDialog: ($) =>
      $.model.addOpen && !$.model.adding ? $.evolve({ addOpen: false }).run(focusAdd) : $.model,
    FocusedAdd: ($) => $.model,
    SubmittedAddForm: ($) => {
      const form = AddValidation.submit($.model.form);
      return Option.match(AddValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef })),
        onSome: ({ url, fileName, tags }) =>
          $.model.adding
            ? $.model
            : $.evolve({ form: () => form, adding: true, notice: () => Notice.Idle() }).run(
                AddJob.make({ url, fileName: fileName ?? "", tags: parseTags(tags ?? "") }),
              ),
      });
    },
    // The dialog closes and the new row lights up, in a view that shows it.
    SucceededAddJob: ($, { job }) => {
      const view = $.props.route.search.view;
      const next = $.evolve({
        form: () => blank,
        adding: false,
        addOpen: false,
        highlight: job.id,
        query: (query) => (matchesSearch(job, query) ? query : ""),
        announcement: `Added ${jobName(job)}.`,
      }).run(focusAdd);
      return inView(view, job.state) ? next : next.run(patch($.props.route, { view: undefined }));
    },
    FailedAddJob: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ adding: false }).emit(DownloadsEvents.LostSession())
        : $.evolve({ adding: false, notice: () => Notice.Refused({ reason }) }),
    // A single row's action: its reply goes to the row and the single banner, never a batch.
    ClickedControl: ($, { id, action }) =>
      $.evolve({ actionError: null, menuFor: null, trackingEnded: false }).run(
        ControlJob.make({ id, action, batch: null }),
      ),
    ClickedBulk: ($, { action }) => {
      const jobs = Option.getOrElse(AsyncResult.value($.queries.jobs), () => []);
      const selected = new Set($.model.selected);
      const view = $.props.route.search.view;
      const ticked = jobs.filter(
        (job) =>
          selected.has(job.id) && inView(view, job.state) && matchesSearch(job, $.model.query),
      );
      const targets = eligible(action, ticked);
      // One bulk action at a time: a second waits until the first has its report.
      if (targets.length === 0 || $.model.batch !== null) return $.model;
      if (action === "cancel") {
        return $.evolve({
          confirming: {
            ids: targets.map((job) => job.id),
            names: targets.map(jobName),
            bulk: true,
          },
          actionError: null,
        });
      }
      const batch = $.model.batchCount + 1;
      // The live region is emptied, so the next report is announced even with the same words.
      return $.evolve({
        actionError: null,
        report: null,
        announcement: "",
        trackingEnded: false,
        batchCount: batch,
        batch: {
          id: batch,
          action,
          targets: targets.map((job) => ({ id: job.id, name: jobName(job) })),
          results: [],
        },
      }).run(...targets.map((job) => ControlJob.make({ id: job.id, action, batch })));
    },
    ClickedCancel: ($, { id, name }) =>
      $.evolve({
        confirming: { ids: [id], names: [name], bulk: false },
        actionError: null,
        menuFor: null,
      }),
    ClosedCancelDialog: ($) =>
      $.model.confirming === null ? $.model : $.evolve({ confirming: null }),
    ConfirmedCancel: ($) => {
      const confirming = $.model.confirming;
      if (confirming === null) return $.model;
      // A single row's cancel reports on its own and leaves a bulk action in flight alone.
      if (!confirming.bulk) {
        return $.evolve({ confirming: null, actionError: null, trackingEnded: false }).run(
          ...confirming.ids.map((id) => ControlJob.make({ id, action: "cancel", batch: null })),
        );
      }
      if ($.model.batch !== null) return $.evolve({ confirming: null });
      const batch = $.model.batchCount + 1;
      // The confirmed targets stay with the action until each has answered.
      return $.evolve({
        confirming: null,
        actionError: null,
        report: null,
        announcement: "",
        trackingEnded: false,
        batchCount: batch,
        batch: {
          id: batch,
          action: "cancel",
          targets: confirming.ids.map((id, index) => ({ id, name: confirming.names[index] ?? id })),
          results: [],
        },
      }).run(...confirming.ids.map((id) => ControlJob.make({ id, action: "cancel", batch })));
    },
    SucceededControlJob: ($, { id, batch }) =>
      batch === null
        ? $.model
        : $.set(withResult($.model, batch, { id, outcome: "done", reason: "" })),
    // A bulk reply fills its batch's slot, classed by status; a single row's sets its own banner.
    // A late reply from a batch already reported is no one's answer any more.
    FailedControlJob: ($, { id, batch, status, reason }) =>
      status === 401
        ? $.emit(DownloadsEvents.LostSession())
        : batch === null
          ? $.evolve({ actionError: reason })
          : $.set(withResult($.model, batch, { id, outcome: failedOutcome(status), reason })),
    ClickedRefresh: ($) => $.run(RefreshJobs.make()),
    // The silent targets count as no answer, the report comes, and the next bulk action may
    // start. A reply that arrives later carries a batch id no longer active, and is ignored.
    ExpiredBatch: ($, { batch }) =>
      $.model.batch?.id === batch ? $.set(expireNow($.model)) : $.model,
    ClickedStopWaiting: ($) => ($.model.batch === null ? $.model : $.set(expireNow($.model))),
    ToggledReport: ($) => $.evolve({ reportOpen: (open) => !open }),
    // On a phone, unticking the last card leaves selection mode.
    ToggledRow: ($, { id, checked }) => {
      const selected = checked
        ? [...new Set([...$.model.selected, id])]
        : $.model.selected.filter((one) => one !== id);
      return $.evolve({
        selected: () => selected,
        selecting: (selecting) => selecting && selected.length > 0,
      });
    },
    ToggledAll: ($, { ids, checked }) =>
      $.evolve({
        selected: (selected) =>
          checked
            ? [...new Set([...selected, ...ids])]
            : selected.filter((one) => !ids.includes(one)),
      }),
    ClickedSort: ($, { key }) => {
      const { sort, dir } = $.props.route.search;
      const next = nextSort(sort, dir, key);
      return $.evolve({ announcement: sortAnnouncement(next.sort, next.dir) }).run(
        patch($.props.route, next),
      );
    },
    ChoseSort: ($, { key, dir }) =>
      $.evolve({ menuFor: null, announcement: sortAnnouncement(key, dir) }).run(
        patch($.props.route, { sort: key, dir }),
      ),
    ChangedQuery: ($, { value }) => $.evolve({ query: value }),
    ClearedQuery: ($) =>
      $.evolve({ query: "" }).run(
        HtmlCommand.focus(SearchRef, () => DownloadsMessage.FocusedSearch()),
      ),
    // Selection mode is a phone's: a wide window always shows the tick boxes.
    // A hold started on a phone layout ends with it: its late timer then finds no press.
    ChangedLayout: ($, { compact }) =>
      $.evolve({
        compact,
        searchOpen: false,
        selecting: (selecting) => selecting && compact,
        pressing: null,
      }),
    ClickedSelect: ($) =>
      $.model.selecting
        ? $.evolve({ selecting: false, selected: [] })
        : $.evolve({ selecting: true, menuFor: null }),
    PressedCard: ($, { id, x, y }) => {
      if (!$.model.compact) return $.model;
      const token = $.model.pressCount + 1;
      return $.evolve({ pressCount: token, pressing: { id, token, x, y } }).run(
        HoldTimer.make({ token }),
      );
    },
    MovedPointer: ($, { x, y }) => {
      const pressing = $.model.pressing;
      if (pressing === null) return $.model;
      return Math.hypot(x - pressing.x, y - pressing.y) > DRIFT
        ? $.evolve({ pressing: null })
        : $.model;
    },
    ReleasedCard: ($) => ($.model.pressing === null ? $.model : $.evolve({ pressing: null })),
    HeldCard: ($, { token }) => {
      const pressing = $.model.pressing;
      if (pressing === null || pressing.token !== token) return $.model;
      return $.evolve({
        pressing: null,
        selecting: true,
        menuFor: null,
        selected: (selected) => [...new Set([...selected, pressing.id])],
      });
    },
    OpenedContextMenu: ($) => $.model,
    ClickedSearch: ($) =>
      $.evolve({ searchOpen: true }).run(
        HtmlCommand.focus(SearchRef, () => DownloadsMessage.FocusedSearch()),
      ),
    ClosedSearch: ($) => $.evolve({ searchOpen: false, query: "" }),
    ClearedSelection: ($) => $.evolve({ selected: [], selecting: false }),
    PressedSearch: ($) =>
      $.evolve({ searchOpen: $.model.compact }).run(
        HtmlCommand.focus(SearchRef, () => DownloadsMessage.FocusedSearch()),
      ),
    FocusedSearch: ($) => $.model,
    ToggledMenu: ($, { id, open }) =>
      open
        ? $.evolve({ menuFor: id })
        : $.model.menuFor === id
          ? $.evolve({ menuFor: null })
          : $.model,
    ClickedCopyLink: ($, { url, name }) =>
      $.evolve({ menuFor: null, announcement: "" }).run(CopyLink.make({ url, name })),
    CopiedLink: ($, { name }) => $.evolve({ announcement: `Copied the link of ${name}.` }),
    FailedCopyLink: ($) =>
      $.evolve({ announcement: "The browser refused the copy. Open the menu and try again." }),
    ClickedOpenNavigation: ($) => $.emit(DownloadsEvents.OpenedNavigation()),
    LostSession: ($) => $.emit(DownloadsEvents.LostSession()),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  subscriptions: ({ model }) => [
    // The relative times move on twice a minute.
    Subscription.make(
      "clock",
      Stream.fromEffectSchedule(Clock.currentTimeMillis, Schedule.spaced("30 seconds")).pipe(
        Stream.map((now) => DownloadsMessage.Ticked({ now })),
      ),
    ),
    // `n` adds, `/` and Ctrl+K (Cmd+K on a Mac) search. Typing in a field types.
    HtmlSubscription.keySequences([
      ...(model.addOpen ? [] : [{ key: "n", message: DownloadsMessage.PressedAdd() }]),
      { key: "/", message: DownloadsMessage.PressedSearch() },
      { key: "k", mod: true, whileTyping: true, message: DownloadsMessage.PressedSearch() },
    ]),
    HtmlSubscription.onMediaQuery(PHONE, (compact) => DownloadsMessage.ChangedLayout({ compact })),
    // A bulk action's deadline, keyed on its id: a new batch starts a new one, and a
    // batch that has its report ends the wait.
    ...(model.batch === null
      ? []
      : [
          Subscription.make("batch-deadline", model.batch.id, (batch) =>
            Stream.fromEffect(Effect.flatMap(BatchDeadline, (ms) => Effect.sleep(ms))).pipe(
              Stream.map(() => DownloadsMessage.ExpiredBatch({ batch })),
            ),
          ),
        ]),
  ],
  head: ($) => [Head.title(viewInfo($.props.route.search.view).title)],
  view: (h, model) => {
    const route = h.props.route;
    const { view, sort, dir } = route.search;
    const info = viewInfo(view);
    const keys = Option.getOrElse(AsyncResult.value(h.queries.keys), () => []);
    const result = h.queries.jobs;
    const jobs = AsyncResult.value(result);
    const unreachable = Option.exists(AsyncResult.error(result), (error) => error.status === 0);
    const all = Option.getOrElse(jobs, () => []);
    const inThisView = all.filter((job) => inView(view, job.state));
    const shown = sortJobs(
      inThisView.filter((job) => matchesSearch(job, model.query)),
      sort,
      dir,
    );
    const selected = new Set(model.selected);
    const ticked = shown.filter((job) => selected.has(job.id));
    const counts = countByView(all);
    // While the server is away, the time of the list still shown.
    const fab = model.compact && !model.selecting && !model.addOpen && model.confirming === null;
    const updatedAt = AsyncResult.isSuccess(result)
      ? result.timestamp
      : AsyncResult.isFailure(result)
        ? Option.getOrNull(Option.map(result.previousSuccess, (success) => success.timestamp))
        : null;

    const content = Option.match(jobs, {
      onNone: () =>
        AsyncResult.isFailure(result)
          ? h.div.class("p-4").children(
              failure(
                h,
                Option.match(AsyncResult.error(result), {
                  onNone: () => "Can't list the downloads.",
                  onSome: ({ reason }) => reason,
                }),
              ),
            )
          : skeletonTable(h),
      onSome: () =>
        all.length === 0
          ? emptyState(
              h,
              "empty",
              "No downloads yet.",
              "Paste a link with Add URL, or right-click a link in Chrome and choose Download with Hoard.",
              "add",
            )
          : inThisView.length === 0
            ? emptyState(
                h,
                info.icon,
                info.empty,
                "Choose All to see every download, or add one.",
                "add",
              )
            : shown.length === 0
              ? emptyState(
                  h,
                  "noMatch",
                  `No downloads match “${model.query.trim()}”.`,
                  "Search looks in file names, hosts, tags and who added them.",
                  "clear",
                )
              : jobTable(h, shown, model, route, keys, (id) => h.isRunning(ControlJob, { id })),
    });

    return panel(
      h,
      topBar(h, DownloadsMessage.ClickedOpenNavigation(), ...topBarItems(h, model, ticked)),
      viewHeader(
        h,
        info.title,
        Option.isNone(jobs)
          ? "Loading…"
          : model.query.trim() === ""
            ? summarize(inThisView)
            : `${summarize(shown)} matching “${model.query.trim()}”`,
        ticked.length === 0 || model.compact
          ? null
          : h.p
              .class("text-sm font-medium text-slate-600 tabular-nums dark:text-slate-300")
              .children(`${ticked.length} selected`),
        compactSort(h, model, route),
      ),
      h.div
        .class("list-scroller", fab && "has-fab")
        .attrs({
          role: "region",
          "aria-label": info.title,
          tabindex: "0",
          "aria-busy": Option.isNone(jobs) ? "true" : undefined,
        })
        .children(
          // A hairline that shows under the header once the list has scrolled.
          h.div.class("scroll-edge").attr("aria-hidden", "true"),
          unreachable
            ? h.p
                .class(`banner ${WARNING}`)
                .attr("role", "status")
                .children("Can't reach the server. These may be out of date; trying again…")
            : null,
          model.actionError === null
            ? null
            : h.div.class("banner").children(failure(h, model.actionError)),
          // Back or forward dropped a bulk action still waiting: its outcome isn't known here.
          model.trackingEnded
            ? h.div
                .class("banner")
                .children(
                  h.p
                    .class(WARNING)
                    .attrs({ role: "alert", "data-tracking": "" })
                    .children(TRACKING_ENDED),
                )
            : null,
          // While a bulk action waits for its answers, the next one waits too: say so.
          model.batch === null
            ? null
            : h.div.class("banner flex flex-wrap items-center gap-x-3 gap-y-1").children(
                h.p
                  .class("text-sm text-slate-600 dark:text-slate-300")
                  .attr("data-pending", "")
                  .children(
                    `Waiting for ${plural(
                      model.batch.targets.length - model.batch.results.length,
                      "answer",
                    )}; the next bulk action can start after.`,
                  ),
                // The operator need not wait out the deadline: what hasn't answered counts as no answer.
                button(h, {
                  kind: "text",
                  label: "Stop waiting",
                  className: "min-h-8 px-2 py-1 text-sm",
                  onClick: DownloadsMessage.ClickedStopWaiting(),
                }),
              ),
          // The live region says it; the banner keeps it in sight.
          model.report === null ? null : reportBanner(h, model.report, model.reportOpen),
          content,
        ),
      model.compact && (model.selecting || ticked.length > 0)
        ? selectionBar(h, ticked, model.batch !== null)
        : statusBar(
            h,
            [
              h.span.children(
                `${counts.downloading} downloading · ${counts.queued} queued · ${counts.paused} paused`,
              ),
              updatedAt === null
                ? null
                : h.span.children(
                    "Updated ",
                    h.time
                      .attr("datetime", new Date(updatedAt).toISOString())
                      .children(formatClock(updatedAt)),
                  ),
            ],
            [
              all.length >= LIMITS.listedJobs
                ? h.span.children(`Showing the newest ${LIMITS.listedJobs}.`)
                : null,
            ],
          ),
      // One live region for the page: a copy, a sort, a new download. Loading has its own words.
      h.p
        .class("sr-only live-region")
        .attr("role", "status")
        .children(
          Option.isNone(jobs) && !AsyncResult.isFailure(result)
            ? "Loading downloads…"
            : model.announcement,
        ),
      fab ? addFab(h) : null,
      addDialog(h, model),
      cancelDialog(h, model.confirming),
    );
  },
});

/** The downloads page with its Layers. The root provides the Eden client, Router and clipboard. */
export const Downloads = DownloadsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(ListJobs.layer, AddJob.layer, ControlJob.layer, RefreshJobs.layer).pipe(
      Layer.provide(JobsApi.layer),
      Layer.merge(ListKeys.layer.pipe(Layer.provide(KeysApi.layer))),
      Layer.merge(CopyLink.layer),
      Layer.merge(HoldTimer.layer),
    ),
  ),
);
