/**
 * The Speed & queue page's Schemas: its Model, messages and events. Their own
 * module, so the form draws with them without importing the page.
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

/** Facts the Speed limit page reacts to. */
export const SettingsMessage = UiSchema.TaggedEnum({
  /** The server's settings arrived: an untouched form follows them; an edited one stays. */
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
  /** How many downloads run at once, chosen from the list: saved at once. */
  ChoseAtOnce: { count: Schema.Finite },
  SucceededSaveAtOnce: { choice: Schema.Finite, count: Schema.Finite },
  FailedSaveAtOnce: { choice: Schema.Finite, status: Schema.Finite, reason: Schema.String },
  /** Show speed indicator was ticked or unticked, for this browser. */
  ToggledShowSpeed: { shown: Schema.Boolean },
  ClickedApply: {},
  SucceededApplySettings: { applied: AppliedSettings },
  FailedApplySettings: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** Decoded form of {@link SettingsMessage}. */
export type SettingsMessage = typeof SettingsMessage.Type;

/** What the page tells its parent. */
export const SettingsEvents = UiSchema.TaggedEnum({
  LostSession: {},
  OpenedNavigation: {},
  /** The speed indicator is to show, or not, in this browser. */
  ChangedShowSpeed: { shown: Schema.Boolean },
});

/** What the page says after an action: a success, or a refusal in plain words. */
export const SettingsNotice = UiSchema.TaggedEnum({
  Idle: {},
  Done: { text: Schema.String },
  Refused: { reason: Schema.String },
});

/** Decoded form of {@link SettingsNotice}. */
export type SettingsNotice = typeof SettingsNotice.Type;

/** The Speed & queue page's Model. The saved settings live in the query; this is the form. */
export const SettingsModel = Schema.Struct({
  mode: LimitMode,
  /** The number as typed. */
  amount: Schema.String,
  unit: LimitUnit,
  /** What is wrong with the number, once it was left or submitted. */
  error: Schema.NullOr(Schema.String),
  /**
   * The person changed the form since it last showed the server's limit: a
   * later load leaves it alone, so Save sends what they chose. It stays set
   * while a save runs, and a successful save of the form as it still is clears it.
   */
  edited: Schema.Boolean,
  /** The form as it was submitted, while its save runs; `null` otherwise. */
  submitted: Schema.NullOr(
    Schema.Struct({ mode: LimitMode, amount: Schema.String, unit: LimitUnit }),
  ),
  notice: SettingsNotice,
  /** The number of downloads at once just chosen, until the server has saved it. */
  atOnce: Schema.NullOr(Schema.Finite),
  /** Counts the choices of that number; only the reply to the last one says anything. */
  choice: Schema.Finite,
  /** What the last change of that number came to. */
  queueNotice: SettingsNotice,
});

/** Decoded form of {@link SettingsModel}. */
export type SettingsModel = typeof SettingsModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<SettingsMessage>;
