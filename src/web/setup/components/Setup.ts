import { Effect, Layer, Option, Redacted, Stream } from "effect";
import { Component, Head, Router, Subscription } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { KeyValidation as KeyNameValidation } from "../../keys/rules.ts";
import { KeysApi } from "../../keys/services/KeysApi.ts";
import { AppRoute } from "../../routes.ts";
import { brandMark } from "../../shared/parts.ts";
import { CARD } from "../../../ui/tokens.ts";
import { FinishSetup, MakeExtensionKey, SetUp } from "../commands.ts";
import { ServerAddress, SetupApi } from "../services/SetupApi.ts";
import { accountStep } from "../steps/AccountStep.ts";
import { doneStep } from "../steps/DoneStep.ts";
import { extensionStep } from "../steps/ExtensionStep.ts";
import { keyStep } from "../steps/KeyStep.ts";
import { progress } from "../steps/Progress.ts";
import {
  AccountValidation,
  keyFromFragment,
  prefilled,
  SetupKeyValidation,
  setupKeyOf,
} from "../validation.ts";
import {
  AccountFormRef,
  blankAccount,
  blankKey,
  blankName,
  KeyFormRef,
  Model,
  NameFormRef,
  SetupEvents,
  SetupMessage,
  StepHeading,
} from "./model.ts";

export { ADMIN_COMMAND, LOGS_COMMAND, SetupEvents, SetupMessage } from "./model.ts";
export { FinishSetup, MakeExtensionKey, SetUp } from "../commands.ts";
export { AccountValidation, keyFromFragment, SetupKeyValidation } from "../validation.ts";

/** Focuses the step's heading once the step is drawn. */
const focusStep = HtmlCommand.focus(StepHeading, () => SetupMessage.FocusedStep());

/** Each step's view. */
const STEP_VIEW = {
  key: keyStep,
  account: accountStep,
  extension: extensionStep,
  done: doneStep,
} as const;

/**
 * The first-run wizard, without its Layers, for tests. Four steps: the setup
 * key, the admin account, an optional key for the extension, done. The
 * key, the passwords and the extension's secret are `Redacted` in the Model,
 * so nothing of them reaches history, logs or the page's saved state.
 */
export const SetupNoDeps = Html.component({
  name: "Setup",
  model: Model,
  message: SetupMessage,
  events: SetupEvents,
}).make({
  init: () => ({
    step: "key" as const,
    address: "",
    prefilled: false,
    keyForm: blankKey,
    keyError: null,
    account: blankAccount(""),
    showPassword: false,
    submitting: false,
    accountError: null,
    username: null,
    nameForm: blankName,
    making: false,
    makeError: null,
    made: null,
    madeName: null,
    finishing: false,
  }),
  update: {
    ReadAddress: ($, { setupKey, address }) => {
      const keyForm = prefilled($.model.keyForm, setupKey);
      return keyForm === null
        ? $.evolve({ address })
        : $.evolve({ address, prefilled: true, keyForm: () => keyForm });
    },
    ChangedKey: ($, { value }) =>
      $.evolve({
        keyForm: SetupKeyValidation.change("setupKey", value),
        keyError: null,
        prefilled: false,
      }),
    LeftKey: ($) => $.evolve({ keyForm: SetupKeyValidation.blur("setupKey") }),
    SubmittedKey: ($) => {
      const keyForm = SetupKeyValidation.submit($.model.keyForm);
      return Option.match(SetupKeyValidation.validate(keyForm).value, {
        onNone: () =>
          $.evolve({ keyForm: () => keyForm }).run(FormFocusInvalid.make({ ref: KeyFormRef })),
        onSome: () => $.evolve({ keyForm: () => keyForm, step: "account" }).run(focusStep),
      });
    },
    ClickedBack: ($) => $.evolve({ step: "key", accountError: null }).run(focusStep),
    ChangedUsername: ($, { value }) =>
      $.evolve({ account: AccountValidation.change("username", value), accountError: null }),
    ChangedPassword: ($, { value }) =>
      $.evolve({ account: AccountValidation.change("password", value), accountError: null }),
    ChangedConfirm: ($, { value }) =>
      $.evolve({ account: AccountValidation.change("confirm", value), accountError: null }),
    LeftField: ($, { name }) => $.evolve({ account: AccountValidation.blur(name) }),
    ToggledShowPassword: ($) => $.evolve({ showPassword: (show) => !show }),
    SubmittedAccount: ($) => {
      const account = AccountValidation.submit($.model.account);
      const checked = AccountValidation.validate(account);
      return Option.match(checked.value, {
        onNone: () =>
          $.evolve({ account: () => account }).run(FormFocusInvalid.make({ ref: AccountFormRef })),
        onSome: ({ username, password }) =>
          // One attempt at a time: a second submit would be a second try at the key.
          $.model.submitting
            ? $.model
            : $.evolve({ account: () => account, submitting: true, accountError: null }).run(
                SetUp.make({
                  setupKey: setupKeyOf($.model.keyForm),
                  username: username.trim(),
                  password,
                }),
              ),
      });
    },
    // The key and the passwords leave the Model once they have done their job.
    SucceededSetUp: ($, { username }) =>
      $.evolve({
        step: "extension",
        keyForm: () => blankKey,
        account: () => blankAccount(""),
        showPassword: false,
        submitting: false,
        username,
      })
        .emit(SetupEvents.AccountMade())
        .run(focusStep),
    // Back to the first step, with the key cleared and the reason shown.
    RejectedKey: ($, { reason }) =>
      $.evolve({
        step: "key",
        keyForm: () => blankKey,
        keyError: reason,
        prefilled: false,
        account: ($) => blankAccount(AccountValidation.validate($).fields.username.value),
        showPassword: false,
        submitting: false,
      }).run(focusStep),
    FailedSetUp: ($, { status, reason }) =>
      status === 409
        ? $.evolve({ submitting: false, accountError: reason }).emit(SetupEvents.AlreadySetUp())
        : $.evolve({ submitting: false, accountError: reason }),
    ChangedKeyName: ($, { value }) =>
      $.evolve({ nameForm: KeyNameValidation.change("name", value), makeError: null }),
    LeftKeyName: ($) => $.evolve({ nameForm: KeyNameValidation.blur("name") }),
    SubmittedExtension: ($) => {
      const nameForm = KeyNameValidation.submit($.model.nameForm);
      return Option.match(KeyNameValidation.validate(nameForm).value, {
        onNone: () =>
          $.evolve({ nameForm: () => nameForm }).run(FormFocusInvalid.make({ ref: NameFormRef })),
        onSome: ({ name }) =>
          $.model.making
            ? $.model
            : $.evolve({ nameForm: () => nameForm, making: true, makeError: null }).run(
                MakeExtensionKey.make({ name: name.trim() }),
              ),
      });
    },
    SucceededMakeKey: ($, { name, secret }) =>
      $.evolve({ making: false, made: () => ({ name, secret }), madeName: name }),
    FailedMakeKey: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ making: false }).emit(SetupEvents.LostSession())
        : $.evolve({ making: false, makeError: reason }),
    // The secret leaves the Model with its step.
    ClickedContinue: ($) => $.evolve({ step: "done", made: () => null }).run(focusStep),
    ClickedSkip: ($) =>
      $.evolve({ step: "done", made: () => null, makeError: null }).run(focusStep),
    ClickedFinish: ($) =>
      $.model.finishing || $.model.username === null
        ? $.model
        : $.evolve({ finishing: true }).run(FinishSetup.make({ username: $.model.username })),
    FinishedSetup: ($) => $.evolve({ finishing: false }).emit(SetupEvents.Finished()),
    FocusedStep: ($) => $.model,
  },
  // The address and a key in its fragment, read once as the wizard opens. The
  // fragment never reaches a server or a proxy's log; it is dropped from the
  // address bar here so history does not keep the key either.
  subscriptions: () => [
    Subscription.make(
      "address",
      Stream.fromEffect(
        Effect.gen(function* () {
          const router = yield* Router.Router;
          const address = yield* ServerAddress;
          const key = keyFromFragment(router.location().hash);
          if (key !== null) yield* router.replace(AppRoute.Setup());
          return SetupMessage.ReadAddress({
            setupKey: key === null ? null : Redacted.make(key),
            address,
          });
        }),
      ),
    ),
  ],
  head: () => [Head.title("Set up Hoard")],
  view: (h, model) =>
    h.main
      .class(
        "flex min-h-dvh w-full flex-col items-center gap-6 bg-slate-50 px-4 py-8 sm:py-12 dark:bg-slate-950",
      )
      .children(
        h.div
          .class("flex items-center gap-3")
          .children(
            brandMark(h, "size-10"),
            h.span.class("text-2xl font-semibold tracking-tight").children("Hoard"),
          ),
        progress(h, model.step),
        h.div.class(`${CARD} w-full max-w-xl p-6 sm:p-8`).children(STEP_VIEW[model.step](h, model)),
      ),
});

/** The wizard with its Layers. The root provides the Eden client, the Router, the address and the clipboard. */
export const Setup = SetupNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      SetUp.layer.pipe(Layer.provide(SetupApi.layer)),
      MakeExtensionKey.layer.pipe(Layer.provide(KeysApi.layer)),
      FinishSetup.layer,
    ),
  ),
);
