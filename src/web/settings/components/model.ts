/**
 * The Settings page's Schemas: its Model, messages and events. Their own
 * module, so the form and the about block draw with them without importing
 * the page.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { AppliedSettings, ServerSettings } from "../../../domain/Settings.ts";
import { LIMIT_UNITS } from "../speedLimit.ts";

/** The unit the limit is typed in. */
export const LimitUnit = Schema.Literals(LIMIT_UNITS);

/** Off, or a limit for each download. */
export const LimitMode = Schema.Literals(["off", "limit"]);

/** Facts the Settings page reacts to. */
export const SettingsMessage = UiSchema.TaggedEnum({
  /** The server's settings arrived: the form starts from them, once. */
  LoadedSettings: { settings: ServerSettings },
  ChoseMode: { mode: LimitMode },
  ChangedAmount: { value: Schema.String },
  LeftAmount: {},
  /** The number got the focus, after a submit it failed. */
  FocusedAmount: {},
  ChoseUnit: { unit: LimitUnit },
  /** A preset, in bytes per second: it fills the form, Save still commits it. */
  ChosePreset: { bytes: Schema.Finite },
  SubmittedSettings: {},
  SucceededSaveSettings: { settings: ServerSettings },
  FailedSaveSettings: { status: Schema.Finite, reason: Schema.String },
  ClickedApply: {},
  SucceededApplySettings: { applied: AppliedSettings },
  FailedApplySettings: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** Decoded form of {@link SettingsMessage}. */
export type SettingsMessage = typeof SettingsMessage.Type;

/** What the page tells its parent. */
export const SettingsEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** What the page says after an action: a success, or a refusal in plain words. */
export const SettingsNotice = UiSchema.TaggedEnum({
  Idle: {},
  Done: { text: Schema.String },
  Refused: { reason: Schema.String },
});

/** The Settings page's Model. The saved settings live in the query; this is the form. */
export const SettingsModel = Schema.Struct({
  mode: LimitMode,
  /** The number as typed. */
  amount: Schema.String,
  unit: LimitUnit,
  /** What is wrong with the number, once it was left or submitted. */
  error: Schema.NullOr(Schema.String),
  /** The form was filled from the server; later loads leave what is typed alone. */
  loaded: Schema.Boolean,
  notice: SettingsNotice,
});

/** Decoded form of {@link SettingsModel}. */
export type SettingsModel = typeof SettingsModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<SettingsMessage>;
