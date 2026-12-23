/**
 * The keys page's Schemas: its Model, messages and events. Their own module,
 * so the table and the dialogs draw with them without importing the page.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { KeyValidation } from "../rules.ts";

const Secret = Schema.Redacted(Schema.String);

/** Facts the keys page reacts to. */
export const KeysMessage = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  LeftName: {},
  SubmittedNewKey: {},
  SucceededCreateKey: { name: Schema.String, secret: Secret },
  FailedCreateKey: { status: Schema.Finite, reason: Schema.String },
  ClosedSecretDialog: {},
  ClickedDelete: { name: Schema.String },
  ClosedDeleteDialog: {},
  ConfirmedDelete: {},
  SucceededDeleteKey: { name: Schema.String },
  FailedDeleteKey: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  Ticked: { now: Schema.Finite },
  ClickedNewKey: {},
  ClosedNewKeyDialog: {},
  ToggledMenu: { name: Schema.String, open: Schema.Boolean },
  ClickedOpenNavigation: {},
});

/** Decoded form of {@link KeysMessage}. */
export type KeysMessage = typeof KeysMessage.Type;

/** What the page tells its parent. */
export const KeysEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** What the page says after an action: a success, or a refusal. */
export const KeysNotice = UiSchema.TaggedEnum({
  Idle: {},
  Done: { text: Schema.String },
  Refused: { reason: Schema.String },
});

/** The keys page's Model. Listed keys live in the query, never here. */
export const KeysModel = Schema.Struct({
  form: KeyValidation.State,
  /** The new key dialog is open. */
  naming: Schema.Boolean,
  /** The key whose row menu is open. */
  menuFor: Schema.NullOr(Schema.String),
  creating: Schema.Boolean,
  /** A new key, until its dialog is closed: the only time its secret is shown. */
  created: Schema.NullOr(Schema.Struct({ name: Schema.String, secret: Secret })),
  /** The key whose deletion waits for a yes. */
  deleting: Schema.NullOr(Schema.String),
  notice: KeysNotice,
  now: Schema.Finite,
});

/** Decoded form of {@link KeysModel}. */
export type KeysModel = typeof KeysModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<KeysMessage>;
