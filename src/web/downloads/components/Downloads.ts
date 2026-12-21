import { Clock, Effect, Layer, Option, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import { DASHBOARD, isFinished, type Job, type JobState, LIMITS } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { ListKeys } from "../../keys/queries/ListKeys.ts";
import { KeysApi } from "../../keys/services/KeysApi.ts";
import {
  formatBytes,
  formatDateTime,
  formatEta,
  formatRelative,
  formatSpeed,
} from "../../shared/format.ts";
import { dialogTitle, failure, jobHost, jobName, statePill, waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import {
  CARD,
  DIALOG,
  ERROR,
  FAILURE,
  HINT,
  INPUT,
  LABEL,
  SUCCESS,
  WARNING,
} from "../../shared/styles.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Which jobs the list shows. */
export const Filter = Schema.Literals(["all", "active", "paused", "done", "failed", "cancelled"]);

/** Decoded form of {@link Filter}. */
export type Filter = typeof Filter.Type;

/** The filters in the order they are offered, with their labels. */
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "All"],
  ["active", "Active"],
  ["paused", "Paused"],
  ["done", "Done"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
];

/** Whether a job in `state` shows under `filter`. Active is everything still moving. */
export const shows = (filter: Filter, state: JobState): boolean => {
  switch (filter) {
    case "all":
      return true;
    case "active":
      return !isFinished(state) && state !== "paused";
    default:
      return state === filter;
  }
};

/** How many jobs each filter shows. */
export const countByFilter = (jobs: ReadonlyArray<Job>): Readonly<Record<Filter, number>> => {
  const counts: Record<Filter, number> = {
    all: 0,
    active: 0,
    paused: 0,
    done: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const job of jobs) {
    for (const [filter] of FILTERS) if (shows(filter, job.state)) counts[filter] += 1;
  }
  return counts;
};

/**
 * Who added a job, for its row: `from laptop`, `from laptop (revoked)` or
 * `from dashboard`; `null` for jobs from before this was recorded. A key is
 * matched by id, since a revoked key's name may be in use again.
 */
export const sourceLabel = (job: Job, keys: ReadonlyArray<ApiKeyInfo>): string | null => {
  if (job.createdBy === null) return null;
  if (job.createdByKeyId === null) {
    return job.createdBy === DASHBOARD ? "from dashboard" : `from ${job.createdBy}`;
  }
  const key = keys.find((candidate) => candidate.id === job.createdByKeyId);
  return key?.revokedAt ? `from ${job.createdBy} (revoked)` : `from ${job.createdBy}`;
};

const Action = Schema.Literals(["pause", "resume", "cancel"]);

/** Rules of the add form. */
export const AddValidation = Validation.make(
  {
    url: {
      required: "Enter the address of a file",
      rules: [
        [
          (url) => /^https?:\/\/\S+$/i.test(url.trim()) && URL.canParse(url.trim()),
          "Start with https:// or http://, such as https://example.com/file.iso",
        ],
      ],
    },
    fileName: {
      rules: [
        [
          (name) => name.trim().length <= LIMITS.fileNameLength,
          `At most ${LIMITS.fileNameLength} characters`,
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

const FieldName = Schema.Literals(["url", "fileName"]);

/** Facts the downloads page reacts to. */
export const DownloadsMessage = UiSchema.TaggedEnum({
  ChangedUrl: { value: Schema.String },
  ChangedFileName: { value: Schema.String },
  LeftField: { name: FieldName },
  SubmittedAddForm: {},
  SucceededAddJob: { name: Schema.String },
  FailedAddJob: { status: Schema.Finite, reason: Schema.String },
  ChoseFilter: { filter: Filter },
  ClickedControl: { id: Schema.String, action: Action },
  ClickedCancel: { id: Schema.String, name: Schema.String },
  ClosedCancelDialog: {},
  ConfirmedCancel: {},
  SucceededControlJob: {},
  FailedControlJob: { status: Schema.Finite, reason: Schema.String },
  ClickedRefresh: {},
  LostSession: {},
  Ticked: { now: Schema.Finite },
});

/** What the page tells its parent. */
export const DownloadsEvents = UiSchema.TaggedEnum({ LostSession: {} });

/** Adds a download. The list refetches after it. */
export class AddJob extends Command.Service<AddJob>()("downloads/AddJob", {
  args: { url: Schema.String, fileName: Schema.String },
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
            onSuccess: (job) => DownloadsMessage.SucceededAddJob({ name: jobName(job) }),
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

const Notice = UiSchema.TaggedEnum({
  Idle: {},
  Added: { name: Schema.String },
  Refused: { reason: Schema.String },
});

const Model = Schema.Struct({
  form: AddValidation.State,
  adding: Schema.Boolean,
  notice: Notice,
  filter: Filter,
  /** The job whose cancel waits for a yes. */
  confirming: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  actionError: Schema.NullOr(Schema.String),
  /** Epoch milliseconds, for relative times; set by the clock subscription. */
  now: Schema.Finite,
});

/** Root of the add form, to focus its first invalid field. */
const AddFormRef = Html.ref("AddForm", "form");

const blank = AddValidation.init({ url: "", fileName: "" });

/** Its own message, so the view's handlers stay typed. */
type H = Html.H<typeof DownloadsMessage.Type>;

/** Percent done, or `null` when the size is unknown. */
const percentOf = ({ state, sizeBytes, doneBytes }: Job): number | null =>
  state === "done"
    ? 100
    : sizeBytes === null || sizeBytes === 0
      ? null
      : Math.min(100, Math.floor((doneBytes / sizeBytes) * 100));

/** The buttons a job's state allows, as the server's rules do. */
const actions = (h: H, job: Job, name: string, busy: boolean) => {
  if (isFinished(job.state)) return null;
  const paused = job.state === "paused";
  return h.div
    .class("flex shrink-0 gap-2 @4xl:col-start-4 @4xl:row-start-1 @4xl:justify-end")
    .children(
      button(h, {
        kind: "icon",
        // Per job: the tooltip id is derived from the key, and every row has these buttons.
        key: `${paused ? "resume" : "pause"}:${job.id}`,
        label: `${paused ? "Resume" : "Pause"} ${name}`,
        icon: paused ? "resume" : "pause",
        tone: paused ? "primary" : "neutral",
        busy,
        onClick: DownloadsMessage.ClickedControl({
          id: job.id,
          action: paused ? "resume" : "pause",
        }),
      }),
      button(h, {
        kind: "icon",
        key: `cancel:${job.id}`,
        label: `Cancel ${name}`,
        icon: "cancel",
        tone: "danger",
        onClick: DownloadsMessage.ClickedCancel({ id: job.id, name }),
      }),
    );
};

/** One job: name and origin, state, bar and numbers, actions. */
const jobRow = (h: H, job: Job, source: string | null, now: number, busy: boolean) => {
  const name = jobName(job);
  const percent = percentOf(job);
  const moving = job.state === "downloading";
  const eta = moving ? formatEta(job.sizeBytes, job.doneBytes, job.speedBps) : null;
  const size =
    job.sizeBytes === null
      ? formatBytes(job.doneBytes)
      : `${formatBytes(job.doneBytes)} of ${formatBytes(job.sizeBytes)}`;

  return h.li
    .key(job.id)
    .attr("aria-labelledby", h.id("job", job.id))
    .class(
      "grid grid-cols-1 gap-x-6 gap-y-3 px-4 py-4 sm:px-5 @4xl:grid-cols-[minmax(0,2fr)_7.5rem_minmax(14rem,1.6fr)_6rem] @4xl:items-center",
    )
    .children(
      // Name and actions share the first line on a narrow screen; on a wide
      // one the wrapper steps aside and each takes its own column.
      h.div.class("flex items-start gap-3 @4xl:contents").children(
        h.div.class("min-w-0 flex-1").children(
          h.p
            .class("truncate font-mono text-[0.9375rem] font-medium")
            .attrs({ id: h.id("job", job.id), title: name })
            .children(name),
          h.p
            .class(`mt-0.5 flex flex-wrap items-baseline gap-x-3 ${HINT}`)
            .children(
              h.span
                .class("max-w-full truncate font-mono text-xs leading-5")
                .attr("title", job.url)
                .children(jobHost(job)),
              source === null ? null : h.span.children(source),
              h.span.children(
                "added ",
                h.time
                  .attrs({ datetime: job.createdAt, title: formatDateTime(job.createdAt) })
                  .children(formatRelative(job.createdAt, now)),
              ),
            ),
        ),
        actions(h, job, name, busy),
      ),
      h.div.class("@4xl:col-start-2 @4xl:row-start-1").children(statePill(h, job.state)),
      // The bar and its numbers.
      h.div.class("min-w-0 space-y-1.5 @4xl:col-start-3 @4xl:row-start-1").children(
        // Without a value the bar moves, which only fits a transfer of unknown size.
        // The host writes `value` as a property, and clearing it leaves 0, so
        // the moving bar is its own element, made without one.
        percent === null && moving
          ? h.progress
              .key("moving")
              .class("meter")
              .attrs({ "aria-label": `Progress of ${name}`, max: "100", "data-state": job.state })
          : h.progress
              .key("still")
              .class("meter")
              .attrs({
                "aria-label": `Progress of ${name}`,
                max: "100",
                value: String(percent ?? 0),
                "data-state": job.state,
              }),
        h.p
          .class(`flex flex-wrap justify-between gap-x-3 tabular-nums ${HINT}`)
          .children(
            h.span.children(percent === null ? size : `${percent}% · ${size}`),
            moving
              ? h.span.children(
                  eta === null
                    ? formatSpeed(job.speedBps)
                    : `${formatSpeed(job.speedBps)} · ${eta} left`,
                )
              : null,
          ),
      ),
      job.error === null || job.state !== "failed"
        ? null
        : h.p.class(`${FAILURE} @4xl:col-span-4`).children(job.error),
    );
};

/** The add form. */
const addForm = (h: H, model: typeof Model.Type) => {
  const { fields } = AddValidation.validate(model.form);
  const field = (
    name: typeof FieldName.Type,
    label: string,
    attributes: Readonly<Record<string, string | undefined>>,
    onInput: (value: string) => typeof DownloadsMessage.Type,
  ) => {
    const state = fields[name];
    return h.div.class("min-w-0 space-y-1.5").children(
      h.label.class(LABEL).attr("for", h.id(name)).children(label),
      h.input
        .class(INPUT)
        .attrs({
          ...attributes,
          id: h.id(name),
          name,
          readonly: model.adding ? "" : undefined,
          "aria-invalid": state._tag === "Invalid" ? "true" : undefined,
          "aria-describedby": h.id(`${name}-error`),
        })
        .value(state.value)
        .on("input", ({ value }) => onInput(value))
        .on("blur", DownloadsMessage.LeftField({ name })),
      h.p
        .class(ERROR)
        .attr("id", h.id(`${name}-error`))
        .children(state._tag === "Invalid" ? state.errors[0] : null),
    );
  };

  return h.section
    .class(`${CARD} p-4 sm:p-5`)
    .attr("aria-labelledby", h.id("add-title"))
    .children(
      h.h2
        .class("text-base font-semibold")
        .attr("id", h.id("add-title"))
        .children("Add a download"),
      h.form
        .ref(AddFormRef)
        .class(
          "mt-3 grid gap-x-4 gap-y-2 md:grid-cols-[minmax(0,3fr)_minmax(0,1.4fr)_auto] md:items-start",
        )
        .attrs({ novalidate: "", "aria-labelledby": h.id("add-title") })
        .on("submit", DownloadsMessage.SubmittedAddForm())
        .children(
          field(
            "url",
            "Address",
            {
              type: "url",
              required: "",
              inputmode: "url",
              autocomplete: "off",
              spellcheck: "false",
              autocapitalize: "none",
              placeholder: "https://example.com/file.iso",
            },
            (value) => DownloadsMessage.ChangedUrl({ value }),
          ),
          field(
            "fileName",
            "File name (optional)",
            {
              type: "text",
              autocomplete: "off",
              spellcheck: "false",
              maxlength: String(LIMITS.fileNameLength),
              placeholder: "Picked from the address",
            },
            (value) => DownloadsMessage.ChangedFileName({ value }),
          ),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Add download",
            busyLabel: "Adding…",
            icon: "add",
            busy: model.adding,
            className: "md:mt-6.5",
          }),
        ),
      // Always in the page, so screen readers hear what appears in it.
      h.div.attr("role", "status").children(
        Notice.match(model.notice, {
          Idle: () => null,
          Added: ({ name }) => h.p.class(`mt-3 ${SUCCESS}`).children(`Added ${name}.`),
          Refused: ({ reason }) => h.p.class(`mt-3 ${FAILURE}`).children(reason),
        }),
      ),
    );
};

/** The filter: one radio per filter, drawn as a segmented control, with counts. */
const filterBar = (h: H, model: typeof Model.Type, counts: Readonly<Record<Filter, number>>) =>
  h.search.class("w-full min-w-0 sm:w-auto").children(
    h.fieldset.class("min-w-0").children(
      h.legend.class("sr-only").children("Show"),
      h.div
        .class(
          "flex w-full gap-1 overflow-x-auto rounded-xl border border-slate-300 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-900 sm:w-fit",
        )
        .children(
          FILTERS.map(([filter, label]) =>
            h.label
              .key(filter)
              .class(
                "relative flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-white/70 has-checked:bg-white has-checked:text-slate-950 has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-emerald-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:has-checked:bg-slate-700 dark:has-checked:text-white dark:has-focus-visible:outline-emerald-400",
              )
              .children(
                h.input
                  .class("sr-only")
                  .attrs({ type: "radio", name: h.id("filter"), value: filter })
                  .checked(model.filter === filter)
                  .on("change", DownloadsMessage.ChoseFilter({ filter })),
                label,
                " ",
                h.span
                  .class(
                    "min-w-6 rounded-full bg-slate-200 px-1.5 text-center text-xs tabular-nums dark:bg-slate-800",
                  )
                  .children(String(counts[filter])),
              ),
          ),
        ),
    ),
  );

/** The question before a cancel: a native modal dialog. */
const cancelDialog = (h: H, confirming: (typeof Model.Type)["confirming"], busy: boolean) =>
  h.dialog
    .class(DIALOG)
    .attr("aria-labelledby", h.id("cancel-title"))
    .modal(confirming !== null)
    .on("cancel", DownloadsMessage.ClosedCancelDialog())
    .on("close", DownloadsMessage.ClosedCancelDialog())
    .children(
      dialogTitle(
        h,
        h.id("cancel-title"),
        "Cancel this download?",
        DownloadsMessage.ClosedCancelDialog(),
      ),
      h.p
        .class("mt-2 text-sm break-words")
        .children(
          confirming === null
            ? null
            : `${confirming.name} stops, and its partly downloaded file is deleted. This can't be undone.`,
        ),
      h.div.class("mt-6 flex flex-wrap justify-end gap-2").children(
        // The destructive answer first, so the safe one never moves under the pointer.
        button(h, {
          kind: "icon-text",
          tone: "danger",
          label: "Cancel download",
          icon: "cancel",
          disabled: busy,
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

/** The downloads page, without its Layers, for tests. */
export const DownloadsNoDeps = Html.component({
  name: "Downloads",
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
  // Nothing in flight comes back with Back and forward.
  restore: (model) => ({ ...model, adding: false, confirming: null, notice: Notice.Idle() }),
}).make({
  init: () => ({
    form: blank,
    adding: false,
    notice: Notice.Idle(),
    filter: "all" as const,
    confirming: null,
    actionError: null,
    now: 0,
  }),
  update: {
    ChangedUrl: ($, { value }) =>
      $.evolve({ form: AddValidation.change("url", value), notice: () => Notice.Idle() }),
    ChangedFileName: ($, { value }) =>
      $.evolve({ form: AddValidation.change("fileName", value), notice: () => Notice.Idle() }),
    LeftField: ($, { name }) => $.evolve({ form: AddValidation.blur(name) }),
    SubmittedAddForm: ($) => {
      const form = AddValidation.submit($.model.form);
      return Option.match(AddValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef })),
        onSome: ({ url, fileName }) =>
          $.model.adding
            ? $.model
            : $.evolve({ form: () => form, adding: true, notice: () => Notice.Idle() }).run(
                AddJob.make({ url, fileName: fileName ?? "" }),
              ),
      });
    },
    SucceededAddJob: ($, { name }) =>
      $.evolve({ form: () => blank, adding: false, notice: () => Notice.Added({ name }) }),
    FailedAddJob: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ adding: false }).emit(DownloadsEvents.LostSession())
        : $.evolve({ adding: false, notice: () => Notice.Refused({ reason }) }),
    ChoseFilter: ($, { filter }) => $.evolve({ filter }),
    ClickedControl: ($, { id, action }) =>
      $.evolve({ actionError: null }).run(ControlJob.make({ id, action })),
    ClickedCancel: ($, { id, name }) => $.evolve({ confirming: { id, name }, actionError: null }),
    ClosedCancelDialog: ($) =>
      $.model.confirming === null ? $.model : $.evolve({ confirming: null }),
    ConfirmedCancel: ($) =>
      $.model.confirming === null
        ? $.model
        : $.evolve({ confirming: null }).run(
            ControlJob.make({ id: $.model.confirming.id, action: "cancel" }),
          ),
    SucceededControlJob: ($) => $.model,
    FailedControlJob: ($, { status, reason }) =>
      status === 401 ? $.emit(DownloadsEvents.LostSession()) : $.evolve({ actionError: reason }),
    ClickedRefresh: ($) => $.run(RefreshJobs.make()),
    LostSession: ($) => $.emit(DownloadsEvents.LostSession()),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  // The relative times move on twice a minute.
  subscriptions: () => [
    Subscription.make(
      "clock",
      Stream.fromEffectSchedule(Clock.currentTimeMillis, Schedule.spaced("30 seconds")).pipe(
        Stream.map((now) => DownloadsMessage.Ticked({ now })),
      ),
    ),
  ],
  head: () => [Head.title("Downloads")],
  view: (h, model) => {
    const keys = Option.getOrElse(AsyncResult.value(h.queries.keys), () => []);
    const jobs = AsyncResult.value(h.queries.jobs);
    const unreachable = Option.exists(
      AsyncResult.error(h.queries.jobs),
      (error) => error.status === 0,
    );

    const list = Option.match(jobs, {
      onNone: () =>
        AsyncResult.isFailure(h.queries.jobs)
          ? failure(
              h,
              Option.match(AsyncResult.error(h.queries.jobs), {
                onNone: () => "Can't list the downloads.",
                onSome: ({ reason }) => reason,
              }),
            )
          : waiting(h, "Loading downloads…"),
      onSome: (all) => {
        const counts = countByFilter(all);
        const shown = all.filter((job) => shows(model.filter, job.state));
        return h.div.class("space-y-4").children(
          h.div.class("flex flex-wrap items-center justify-between gap-3").children(
            filterBar(h, model, counts),
            h.div.class("flex items-center gap-3").children(
              h.p
                .class(HINT)
                .children(
                  all.length >= LIMITS.listedJobs
                    ? `Showing the newest ${LIMITS.listedJobs}.`
                    : `${counts.active} active of ${counts.all}.`,
                ),
              button(h, {
                kind: "icon",
                label: "Refresh the list",
                icon: "refresh",
                onClick: DownloadsMessage.ClickedRefresh(),
              }),
            ),
          ),
          unreachable
            ? h.p
                .class(WARNING)
                .attr("role", "status")
                .children("Can't reach the server. These may be out of date; trying again…")
            : null,
          model.actionError === null ? null : failure(h, model.actionError),
          all.length === 0
            ? h.div
                .class(`${CARD} flex flex-col items-center gap-2 px-6 py-14 text-center`)
                .children(
                  h.p.class("text-base font-medium").children("No downloads yet."),
                  h.p
                    .class(HINT)
                    .children(
                      "Paste a link above, or right-click a link in Chrome and choose Download with Hoard.",
                    ),
                )
            : shown.length === 0
              ? h.p
                  .class(`${CARD} px-6 py-10 text-center ${HINT}`)
                  .children("Nothing here. Choose All to see every download.")
              : h.div.class(`${CARD} @container overflow-hidden`).children(
                  h.ul
                    .class("divide-y divide-slate-200 dark:divide-slate-800")
                    .attr("aria-label", "Downloads")
                    .children(
                      shown.map((job) =>
                        jobRow(
                          h,
                          job,
                          sourceLabel(job, keys),
                          model.now,
                          h.isRunning(ControlJob, { id: job.id }),
                        ),
                      ),
                    ),
                ),
        );
      },
    });

    // The dialog stays outside the spaced column, whose margins would pin it to the top.
    return h.div.children(
      h.div
        .class("space-y-6")
        .children(
          h.h1.class("text-2xl font-semibold tracking-tight").children("Downloads"),
          addForm(h, model),
          list,
        ),
      cancelDialog(h, model.confirming, false),
    );
  },
});

/** The downloads page with its Layers. The root provides the Eden client. */
export const Downloads = DownloadsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(ListJobs.layer, AddJob.layer, ControlJob.layer, RefreshJobs.layer).pipe(
      Layer.provide(JobsApi.layer),
      Layer.merge(ListKeys.layer.pipe(Layer.provide(KeysApi.layer))),
    ),
  ),
);
