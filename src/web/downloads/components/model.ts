/**
 * The downloads page's Schemas: its Model, the rules of the add form, and the
 * messages and events every part of the page sends. Their own module, so the
 * table, the rows and the dialogs draw with them without importing the page.
 */
import { Context, Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Job, LIMITS } from "../../../domain/Job.ts";
import { parseTags, SortDirection, SortKey } from "../list.ts";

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
    tags: {
      rules: [
        [(text) => parseTags(text).length <= 32, "At most 32 tags"],
        [
          (text) => parseTags(text).every((tag) => tag.length <= LIMITS.tagLength),
          `Each tag at most ${LIMITS.tagLength} characters`,
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/** The fields of the add form. */
export const FieldName = Schema.Literals(["url", "fileName", "tags"]);

/** A change of state the user can ask for. */
export const Action = Schema.Literals(["pause", "resume", "cancel"]);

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
 *   partly changed (a cancel that paused and deleted, then failed to save)
 * - `unconfirmed`: no answer came, and the job may or may not have changed
 */
export const Outcome = Schema.Struct({
  id: Schema.String,
  outcome: Schema.Literals(["done", "refused", "incomplete", "unconfirmed"]),
  reason: Schema.String,
});

/** How a failed request ended, by its HTTP status: 0 is no answer at all. */
export const failedOutcome = (status: number): "refused" | "incomplete" | "unconfirmed" =>
  status === 0 ? "unconfirmed" : status >= 500 ? "incomplete" : "refused";

/** A bulk action in flight. */
export const Batch = Schema.Struct({
  /** Names this batch's requests: replies carry it, and only they fill its slots. */
  id: Schema.Finite,
  action: Action,
  targets: Schema.Array(Target),
  results: Schema.Array(Outcome),
});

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
  ChangedUrl: { value: Schema.String },
  ChangedFileName: { value: Schema.String },
  ChangedTags: { value: Schema.String },
  LeftField: { name: FieldName },
  ClickedAdd: {},
  ClosedAddDialog: {},
  SubmittedAddForm: {},
  SucceededAddJob: { job: Job },
  FailedAddJob: { status: Schema.Finite, reason: Schema.String },
  ClickedControl: { id: Schema.String, action: Action },
  ClickedBulk: { action: Action },
  ClickedCancel: { id: Schema.String, name: Schema.String },
  ClosedCancelDialog: {},
  ConfirmedCancel: {},
  /** `batch` is the bulk action that sent the request, or `null` for a single row's. */
  SucceededControlJob: { id: Schema.String, batch: Schema.NullOr(Schema.Finite) },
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

/** What the add dialog says after a try. */
export const Notice = UiSchema.TaggedEnum({
  Idle: {},
  Refused: { reason: Schema.String },
});

/** The downloads page's Model. Fetched jobs live in the query, never here. */
export const Model = Schema.Struct({
  form: AddValidation.State,
  adding: Schema.Boolean,
  addOpen: Schema.Boolean,
  notice: Notice,
  /** Ids of the ticked rows. Rows outside the current view are kept but not acted on. */
  selected: Schema.Array(Schema.String),
  /** The jobs whose cancel waits for a yes, with their names for the question. */
  confirming: Schema.NullOr(
    Schema.Struct({
      ids: Schema.Array(Schema.String),
      names: Schema.Array(Schema.String),
      /** Asked from the bulk toolbar: its outcome is reported as a batch. */
      bulk: Schema.Boolean,
    }),
  ),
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
  /** The row whose menu is open. */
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
  /** Counts presses, so a timer that fires late for an old press is ignored. */
  pressCount: Schema.Finite,
});

/** Decoded form of {@link Model}. */
export type Model = typeof Model.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<DownloadsMessage>;
