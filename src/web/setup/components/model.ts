/**
 * The wizard's Schemas: its steps, Model, messages and events, and the refs
 * its steps focus. Their own module, so each step draws with them without
 * importing the wizard.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { KeyValidation as KeyNameValidation } from "../../keys/rules.ts";
import {
  AccountField,
  AccountValidation,
  emptySecret,
  Secret,
  SetupKeyValidation,
} from "../validation.ts";

/** The steps, in order. */
export const Step = Schema.Literals(["key", "account", "extension", "done"]);

/** What each step is called in the progress indicator. */
export const STEPS: ReadonlyArray<{ readonly step: typeof Step.Type; readonly label: string }> = [
  { step: "key", label: "Setup key" },
  { step: "account", label: "Admin" },
  { step: "extension", label: "Extension" },
  { step: "done", label: "Done" },
];

/** The browser extension's key is named this unless the person chooses another name. */
export const DEFAULT_KEY_NAME = "browser";

/** The command that prints the key, for a Docker install. */
export const LOGS_COMMAND = "docker compose logs hoard";

/** The command that makes the first admin without this page, for a Docker install. */
export const ADMIN_COMMAND = "docker compose exec hoard hoard admin set <username>";

/** Facts the wizard reacts to. */
export const SetupMessage = UiSchema.TaggedEnum({
  ReadAddress: { setupKey: Schema.NullOr(Secret), address: Schema.String },
  ChangedKey: { value: Secret },
  LeftKey: {},
  SubmittedKey: {},
  ClickedBack: {},
  ChangedUsername: { value: Schema.String },
  ChangedPassword: { value: Secret },
  ChangedConfirm: { value: Secret },
  LeftField: { name: AccountField },
  ToggledShowPassword: {},
  SubmittedAccount: {},
  SucceededSetUp: { username: Schema.String },
  RejectedKey: { reason: Schema.String },
  FailedSetUp: { status: Schema.Finite, reason: Schema.String },
  ChangedKeyName: { value: Schema.String },
  LeftKeyName: {},
  SubmittedExtension: {},
  SucceededMakeKey: { name: Schema.String, secret: Secret },
  FailedMakeKey: { status: Schema.Finite, reason: Schema.String },
  ClickedContinue: {},
  ClickedSkip: {},
  ClickedFinish: {},
  FinishedSetup: {},
  FocusedStep: {},
});

/** What the wizard tells the app around it. */
export const SetupEvents = UiSchema.TaggedEnum({
  /** The admin exists and is signed in: the wizard must stay up until it is done. */
  AccountMade: {},
  /** The person opened the dashboard. */
  Finished: {},
  /** The server says an admin exists already: ask it where things stand. */
  AlreadySetUp: {},
  /** The sign-in ended under the person. */
  LostSession: {},
});

/** Decoded form of {@link SetupMessage}. */
export type SetupMessage = typeof SetupMessage.Type;

/** The wizard's Model. */
export const Model = Schema.Struct({
  step: Step,
  /** The server's address as the browser reaches it, for the extension's settings. */
  address: Schema.String,
  /** The key came from the address, not from typing. */
  prefilled: Schema.Boolean,
  keyForm: SetupKeyValidation.State,
  /** Why the server refused the key; shown on the first step. */
  keyError: Schema.NullOr(Schema.String),
  account: AccountValidation.State,
  showPassword: Schema.Boolean,
  submitting: Schema.Boolean,
  accountError: Schema.NullOr(Schema.String),
  /** Set once the admin exists. */
  username: Schema.NullOr(Schema.String),
  nameForm: KeyNameValidation.State,
  making: Schema.Boolean,
  makeError: Schema.NullOr(Schema.String),
  /** The extension key, until its step is left: the only time its secret is shown. */
  made: Schema.NullOr(Schema.Struct({ name: Schema.String, secret: Secret })),
  /** The name of the key that was made, kept for the summary. */
  madeName: Schema.NullOr(Schema.String),
  finishing: Schema.Boolean,
});

/** Decoded form of {@link Model}. */
export type Model = typeof Model.Type;

/** An empty key form. */
export const blankKey = SetupKeyValidation.init({ setupKey: emptySecret });
/** An empty account form, keeping a username. */
export const blankAccount = (username: string) =>
  AccountValidation.init({ username, password: emptySecret, confirm: emptySecret });
/** The key name form, with the default name. */
export const blankName = KeyNameValidation.init({ name: DEFAULT_KEY_NAME });

/** Roots of the forms, to focus their first invalid field. */
export const KeyFormRef = Html.ref("SetupKeyForm", "form");
export const AccountFormRef = Html.ref("SetupAccountForm", "form");
export const NameFormRef = Html.ref("SetupNameForm", "form");
/** The step's heading: focus moves here when the step changes, so the change is announced. */
export const StepHeading = Html.ref("SetupStepHeading", "h1");

/** The wizard's view builder, typed by its messages. */
export type H = Html.H<SetupMessage>;
