/**
 * The downloads page's Schemas: its Model, and the messages and events every
 * part of the page sends. Their own module, so the table, the rows and the
 * dialogs draw with them without importing the page. The add form has its
 * own, in `AddForm.ts`.
 */
import { Context, Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Job, RemovedFile } from "../../../domain/Job.ts";
import { SortDirection, SortKey } from "../sort.ts";

/** A change of state the user can ask for. */
export const Action = Schema.Literals(["pause", "resume", "remove"]);

/** Where a waiting job goes from its menu. */
export const Step = Schema.Literals(["top", "up", "down"]);

/** The changes that run at once, without a question first. */
export const RunAction = Schema.Literals(["pause", "resume"]);

/** How long a bulk action waits for its answers before the silent ones count as no answer. */
export const BATCH_DEADLINE_MS = 30_000;

/** The deadline of a bulk action, {@link BATCH_DEADLINE_MS} unless a test gives a shorter one. */
export const BatchDeadline = Context.Reference<number>("hoard/web/BatchDeadline", {
  defaultValue: () => BATCH_DEADLINE_MS,
});

/** One target of a bulk action. */
export const Target = Schema.Struct({ id: Schema.String, name: Schema.String });

/**
 * How one request of a bulk action ended:
 * - `done`
 * - `refused`: the server answered 4xx, so the change never started; with its reason
 * - `incomplete`: the server answered 5xx, which can come after the job was
 *   partly changed (a remove that stopped it and deleted its partial file, then
 *   failed to drop the record)
 * - `unconfirmed`: no answer came, and the job may or may not have changed
 *
 * A removal that is `done` carries what the server did to the job's file.
 */
export const Outcome = Schema.Struct({
  id: Schema.String,
  outcome: Schema.Literals(["done", "refused", "incomplete", "unconfirmed"]),
  reason: Schema.String,
  file: Schema.NullOr(RemovedFile),
});

/** How a failed request ended, by its HTTP status: 0 is no answer at all. */
export const failedOutcome = (status: number): "refused" | "incomplete" | "unconfirmed" =>
  status === 0 ? "unconfirmed" : status >= 500 ? "incomplete" : "refused";

/** A bulk action in flight. */
export const Batch = Schema.Struct({
  /** Names this batch's requests: replies carry it, and only they fill its slots. */
  id: Schema.Finite,
  action: Action,
  /**
   * The targets whose file a removal also deletes: those finished when the
   * question was asked, and only if the person ticked the box. Every other
   * target is removed with `deleteFile=false`, so a job that finished while
   * the question was open keeps its new file.
   */
  deleteFileIds: Schema.Array(Schema.String),
  targets: Schema.Array(Target),
  results: Schema.Array(Outcome),
});

/**
 * Removals waiting for a yes: one row's, the ticked rows', or the whole view's
 * (Clear list). The question counts them and offers to delete the files.
 */
export const Removal = Schema.Struct({
  ids: Schema.Array(Schema.String),
  names: Schema.Array(Schema.String),
  /**
   * The ones finished when the question was asked: the ones it counts as
   * having a file, and the only ones whose file the checkbox deletes.
   */
  finishedIds: Schema.Array(Schema.String),
  scope: Schema.Literals(["row", "selected", "view"]),
  /** "Also delete the files from the server": unticked until the person ticks it. */
  deleteFiles: Schema.Boolean,
});

/** Decoded form of {@link Removal}. */
export type Removal = typeof Removal.Type;

/** What a finished bulk action says, and how it is coloured. */
export const BatchReport = Schema.Struct({
  tone: Schema.Literals(["success", "partial", "failure"]),
  /** Short, for the banner and the live region: counts and the first few names. */
  text: Schema.String,
  /** Every target that didn't succeed, each with how it ended, in target order. */
  failures: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      /** In words: `refused: <reason>`, `failed or incomplete: …` or `no answer: …`. */
      detail: Schema.String,
    }),
  ),
});

/** Facts the downloads page reacts to. */
export const DownloadsMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  /** The add dialog closed without adding. */
  ClosedAddDialog: {},
  /** The add dialog added `job`. */
  AddedJob: { job: Job },
  ClickedControl: { id: Schema.String, action: RunAction },
  /** Move to top, Move up or Move down, in a waiting job's menu. */
  ClickedMove: { id: Schema.String, step: Step },
  /** A waiting job's handle started to be dragged. */
  StartedDrag: { id: Schema.String },
  /** The drag came over another waiting job, or left it. */
  DraggedOver: { id: Schema.String },
  DraggedOut: { id: Schema.String },
  /** The dragged job `id` was dropped on `over`. */
  DroppedOn: { id: Schema.String, over: Schema.String },
  EndedDrag: {},
  SucceededMoveJob: { announcement: Schema.String },
  /** Resume all or Pause all: every job of the view (as searched) whose state allows it. */
  ClickedAll: { action: RunAction },
  /** Resume selected or Pause selected, from the With selected menu. */
  ClickedSelected: { action: RunAction },
  /** A row's Remove. */
  ClickedRemove: { id: Schema.String },
  ClickedRemoveSelected: {},
  ClickedClearList: {},
  ToggledDeleteFiles: { checked: Schema.Boolean },
  ClosedRemoveDialog: {},
  ConfirmedRemove: {},
  /** `batch` is the bulk action that sent the request, or `null` for a single row's. */
  SucceededControlJob: { id: Schema.String, batch: Schema.NullOr(Schema.Finite) },
  SucceededRemoveJob: {
    id: Schema.String,
    name: Schema.String,
    batch: Schema.NullOr(Schema.Finite),
    file: RemovedFile,
  },
  FailedControlJob: {
    id: Schema.String,
    batch: Schema.NullOr(Schema.Finite),
    status: Schema.Finite,
    reason: Schema.String,
  },
  ClickedRefresh: {},
  /** The bulk action `batch` waited its time: the targets still silent count as no answer. */
  ExpiredBatch: { batch: Schema.Finite },
  /** The operator stopped waiting for the bulk action in flight. */
  ClickedStopWaiting: {},
  /** The full list of a report's failures was opened or closed. */
  ToggledReport: {},
  ToggledRow: { id: Schema.String, checked: Schema.Boolean },
  ToggledAll: { ids: Schema.Array(Schema.String), checked: Schema.Boolean },
  ClickedSort: { key: SortKey },
  /** The card layout's sort control: a column, or a direction, chosen from its menu. */
  ChoseSort: { key: SortKey, dir: SortDirection },
  ChangedQuery: { value: Schema.String },
  ClearedQuery: {},
  PressedSearch: {},
  PressedAdd: {},
  FocusedSearch: {},
  FocusedAdd: {},
  ToggledMenu: { id: Schema.String, open: Schema.Boolean },
  /** A row's name, or Details… in its menu. */
  ClickedDetails: { id: Schema.String },
  ClosedDetails: {},
  /** Category…, in a row's menu. */
  ClickedCategory: { id: Schema.String },
  /** A category picked in the dialog, not saved yet. */
  ChoseCategory: { category: Schema.String },
  ClosedCategoryDialog: {},
  SubmittedCategory: {},
  SucceededSetCategory: { announcement: Schema.String },
  ClickedCopyLink: { url: Schema.String, name: Schema.String },
  CopiedLink: { name: Schema.String },
  FailedCopyLink: {},
  ClickedOpenNavigation: {},
  /** The window became phone-sized, or stopped being. */
  ChangedLayout: { compact: Schema.Boolean },
  ClickedSearch: {},
  ClosedSearch: {},
  ClearedSelection: {},
  /** A phone's Select button: into selection mode, or out of it. */
  ClickedSelect: {},
  /** A finger (or pointer) went down on a card, at these coordinates. */
  PressedCard: { id: Schema.String, x: Schema.Finite, y: Schema.Finite },
  MovedPointer: { x: Schema.Finite, y: Schema.Finite },
  ReleasedCard: {},
  /** A press lasted long enough; `token` names which press. */
  HeldCard: { token: Schema.Finite },
  /** The browser's own menu on a long press, which the page keeps away. */
  OpenedContextMenu: {},
  LostSession: {},
  Ticked: { now: Schema.Finite },
});

/** Decoded form of {@link DownloadsMessage}. */
export type DownloadsMessage = typeof DownloadsMessage.Type;

/** What the page tells its parent. */
export const DownloadsEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** The downloads page's Model. Fetched jobs live in the query, never here. */
export const Model = Schema.Struct({
  /** The add dialog is open. */
  addOpen: Schema.Boolean,
  /** Ids of the ticked rows. Rows outside the current view are kept but not acted on. */
  selected: Schema.Array(Schema.String),
  /** The jobs whose removal waits for a yes, with their names for the question. */
  confirming: Schema.NullOr(Removal),
  /** The job whose category is being changed, and the one picked for it. */
  categorizing: Schema.NullOr(Schema.Struct({ id: Schema.String, category: Schema.String })),
  /** The job whose details are shown. */
  detailsOf: Schema.NullOr(Schema.String),
  /** A bulk action in flight: its targets, and each result as it comes back. */
  batch: Schema.NullOr(Batch),
  /** What the last bulk action came to, until the next action. */
  report: Schema.NullOr(BatchReport),
  /** The full list of the report's failures is open. */
  reportOpen: Schema.Boolean,
  /** Counts bulk actions, so each has its own id. */
  batchCount: Schema.Finite,
  /** A pending bulk action was dropped from view (Back or forward): its outcome is unknown here. */
  trackingEnded: Schema.Boolean,
  actionError: Schema.NullOr(Schema.String),
  /** Said once by the page's live region: a copy, a sort. */
  announcement: Schema.String,
  /** The menu that is open: a row's by its job id, or a bar's ({@link BAR_MENUS}). */
  menuFor: Schema.NullOr(Schema.String),
  /** What is typed in the search field. */
  query: Schema.String,
  /** The job just added, briefly highlighted. */
  highlight: Schema.NullOr(Schema.String),
  /** Epoch milliseconds, for relative times; set by the clock subscription. */
  now: Schema.Finite,
  /** A phone-sized window: a compact top bar, and bulk actions only while rows are ticked. */
  compact: Schema.Boolean,
  /** On a phone, the search field is open over the top bar. */
  searchOpen: Schema.Boolean,
  /** On a phone, the cards show their tick boxes and the selection bar. */
  selecting: Schema.Boolean,
  /** A card held down, waiting to become a long press. */
  pressing: Schema.NullOr(
    Schema.Struct({ id: Schema.String, token: Schema.Finite, x: Schema.Finite, y: Schema.Finite }),
  ),
  /** A waiting job being dragged by its handle, and the one it is over. */
  dragging: Schema.NullOr(Schema.Struct({ id: Schema.String, over: Schema.NullOr(Schema.String) })),
  /** Counts presses, so a timer that fires late for an old press is ignored. */
  pressCount: Schema.Finite,
});

/** Decoded form of {@link Model}. */
export type Model = typeof Model.Type;

/** The ids of the bars' menus in {@link Model} `menuFor`; a job id is a UUID, never one of these. */
export const BAR_MENUS = { selected: "bar:with-selected", more: "bar:more" } as const;

/** The page's view builder, typed by its messages. */
export type H = Html.H<DownloadsMessage>;

/** The page as it opens: nothing ticked, open or in flight. */
export const INITIAL: Model = {
  addOpen: false,
  selected: [],
  confirming: null,
  categorizing: null,
  detailsOf: null,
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
  dragging: null,
  pressCount: 0,
};

/**
 * What Back and forward bring back: nothing in flight, no dialog or menu. A
 * bulk action still waiting for answers can't be followed any more, so the
 * page says so instead of guessing its outcome.
 */
export const restoreDownloads = (model: Model): Model => ({
  ...model,
  addOpen: false,
  confirming: null,
  categorizing: null,
  detailsOf: null,
  menuFor: null,
  announcement: "",
  pressing: null,
  dragging: null,
  batch: null,
  trackingEnded: model.trackingEnded || model.batch !== null,
});
