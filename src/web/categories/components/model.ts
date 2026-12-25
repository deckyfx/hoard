/**
 * The Categories page's Schemas: its Model, messages and events. Their own
 * module, so its views draw with them without importing the page.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { CategoryIcon } from "../../../domain/Category.ts";

/** The text fields of the dialog. */
export const CategoryField = Schema.Literals(["name", "extensions", "folder"]);

/** Facts the Categories page reacts to. */
export const CategoriesMessage = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { id: Schema.String },
  ChangedField: { name: CategoryField, value: Schema.String },
  LeftField: { name: CategoryField },
  ChoseIcon: { icon: CategoryIcon },
  ClosedDialog: {},
  SubmittedCategory: {},
  SucceededSaveCategory: { name: Schema.String, created: Schema.Boolean },
  FailedSaveCategory: { status: Schema.Finite, reason: Schema.String },
  ClickedDelete: { id: Schema.String },
  ClosedDeleteDialog: {},
  ConfirmedDelete: {},
  SucceededDeleteCategory: { name: Schema.String },
  FailedDeleteCategory: { status: Schema.Finite, reason: Schema.String },
  /** Sort downloads into folders was turned on or off: saved at once. */
  ToggledSort: { on: Schema.Boolean },
  /** `choice` names the change it answers. */
  SucceededSaveSort: { choice: Schema.Finite, on: Schema.Boolean },
  FailedSaveSort: { choice: Schema.Finite, status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** Decoded form of {@link CategoriesMessage}. */
export type CategoriesMessage = typeof CategoriesMessage.Type;

/** What the page tells its parent. */
export const CategoriesEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** What the page says after an action. */
export const CategoriesNotice = UiSchema.TaggedEnum({
  Idle: {},
  Done: { text: Schema.String },
  Refused: { reason: Schema.String },
});

/** A category as it is being filled in. */
export const CategoryDraft = Schema.Struct({
  /** The one being changed; `null` for a new one. */
  id: Schema.NullOr(Schema.String),
  name: Schema.String,
  icon: CategoryIcon,
  /** As typed: separated by commas or spaces. */
  extensions: Schema.String,
  /** `null` while it follows the name, as a new one's does until it is typed in. */
  folder: Schema.NullOr(Schema.String),
});

/** Decoded form of {@link CategoryDraft}. */
export type CategoryDraft = typeof CategoryDraft.Type;

/** The Categories page's Model. The categories live in the query. */
export const CategoriesModel = Schema.Struct({
  /** What the dialog holds; `null` while it is closed. */
  draft: Schema.NullOr(CategoryDraft),
  /** What is wrong with the draft, once a field was left or it was submitted. */
  problem: Schema.NullOr(Schema.Struct({ field: CategoryField, reason: Schema.String })),
  /** Why the server refused the draft, shown in the dialog. */
  refusal: Schema.NullOr(Schema.String),
  /** The draft is being sent. */
  saving: Schema.Boolean,
  /** The category whose deletion waits for a yes. */
  deleting: Schema.NullOr(Schema.String),
  /** What the page says about sorting, a delete or a saved category. */
  notice: CategoriesNotice,
  /** The sorting just chosen, until the server has saved it. */
  sort: Schema.NullOr(Schema.Boolean),
  /** Counts the changes of the sorting; only the reply to the last one says anything. */
  sortChoice: Schema.Finite,
});

/** Decoded form of {@link CategoriesModel}. */
export type CategoriesModel = typeof CategoriesModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<CategoriesMessage>;
