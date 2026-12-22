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
import { DIALOG, WARNING } from "../../shared/styles.ts";
import { panel, PHONE, searchField, statusBar, topBar, viewHeader } from "../../shell/Panel.ts";
import {
  countByView,
  inView,
  matchesSearch,
  nextSort,
  parseTags,
  sortJobs,
  summarize,
  viewInfo,
} from "../list.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { addDialog, AddFormRef } from "./AddDialog.ts";
import { bulkActions, eligible, refreshButton, selectionBar } from "./BulkActions.ts";
import {
  Action,
  AddValidation,
  DownloadsEvents,
  DownloadsMessage,
  type H,
  Model,
  Notice,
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
  args: { id: Schema.String, action: Action },
  group: ["id"],
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, action }) =>
        api.control(id, action).pipe(
          Effect.match({
            onSuccess: () => DownloadsMessage.SucceededControlJob(),
            onFailure: ({ status, reason }) =>
              DownloadsMessage.FailedControlJob({ status, reason }),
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
      label: "Add URL",
      icon: "add",
      className: "add-url",
      attrs: { "aria-keyshortcuts": "n", "aria-haspopup": "dialog" },
      onClick: DownloadsMessage.ClickedAdd(),
    });
  if (!model.compact) {
    return [add(), bulkActions(h, ticked, h.isRunning(RefreshJobs)), h.div.class("flex-1"), search];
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
    label: "Add URL",
    icon: "add",
    className: "fab",
    attrs: { "aria-keyshortcuts": "n", "aria-haspopup": "dialog" },
    onClick: DownloadsMessage.ClickedAdd(),
  });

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
  // Nothing in flight, and no dialog or menu, comes back with Back and forward.
  restore: (model) => ({
    ...model,
    adding: false,
    addOpen: false,
    confirming: null,
    menuFor: null,
    notice: Notice.Idle(),
    announcement: "",
    pressing: null,
  }),
}).make({
  init: () => ({
    form: blank,
    adding: false,
    addOpen: false,
    notice: Notice.Idle(),
    selected: [],
    confirming: null,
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
      $.model.addOpen && !$.model.adding ? $.evolve({ addOpen: false }) : $.model,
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
      });
      return inView(view, job.state) ? next : next.run(patch($.props.route, { view: undefined }));
    },
    FailedAddJob: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ adding: false }).emit(DownloadsEvents.LostSession())
        : $.evolve({ adding: false, notice: () => Notice.Refused({ reason }) }),
    ClickedControl: ($, { id, action }) =>
      $.evolve({ actionError: null, menuFor: null }).run(ControlJob.make({ id, action })),
    ClickedBulk: ($, { action }) => {
      const jobs = Option.getOrElse(AsyncResult.value($.queries.jobs), () => []);
      const selected = new Set($.model.selected);
      const view = $.props.route.search.view;
      const ticked = jobs.filter(
        (job) =>
          selected.has(job.id) && inView(view, job.state) && matchesSearch(job, $.model.query),
      );
      const targets = eligible(action, ticked);
      if (targets.length === 0) return $.model;
      if (action === "cancel") {
        return $.evolve({
          confirming: { ids: targets.map((job) => job.id), names: targets.map(jobName) },
          actionError: null,
        });
      }
      return $.evolve({ actionError: null }).run(
        ...targets.map((job) => ControlJob.make({ id: job.id, action })),
      );
    },
    ClickedCancel: ($, { id, name }) =>
      $.evolve({ confirming: { ids: [id], names: [name] }, actionError: null, menuFor: null }),
    ClosedCancelDialog: ($) =>
      $.model.confirming === null ? $.model : $.evolve({ confirming: null }),
    ConfirmedCancel: ($) =>
      $.model.confirming === null
        ? $.model
        : $.evolve({ confirming: null }).run(
            ...$.model.confirming.ids.map((id) => ControlJob.make({ id, action: "cancel" })),
          ),
    SucceededControlJob: ($) => $.model,
    FailedControlJob: ($, { status, reason }) =>
      status === 401 ? $.emit(DownloadsEvents.LostSession()) : $.evolve({ actionError: reason }),
    ClickedRefresh: ($) => $.run(RefreshJobs.make()),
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
      const label = { name: "name", size: "size", status: "status", added: "date added" }[key];
      return $.evolve({
        announcement: `Sorted by ${label}, ${next.dir === "asc" ? "ascending" : "descending"}.`,
      }).run(patch($.props.route, next));
    },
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
          content,
        ),
      model.compact && (model.selecting || ticked.length > 0)
        ? selectionBar(h, ticked)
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
        .class("sr-only")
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
