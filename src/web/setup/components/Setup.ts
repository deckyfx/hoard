import { Effect, Equal, Layer, Option, Redacted, Schema, Stream } from "effect";
import { Command, Component, Head, Router, Subscription, UiSchema, Validation } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { PASSWORD, usernameProblem } from "../../../domain/Auth.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { KeyValidation as KeyNameValidation } from "../../keys/components/Keys.ts";
import { ListKeys } from "../../keys/queries/ListKeys.ts";
import { KeysApi } from "../../keys/services/KeysApi.ts";
import { AppRoute } from "../../routes.ts";
import { GetSession } from "../../session/queries/GetSession.ts";
import { SessionState } from "../../session/services/SessionApi.ts";
import { CopyButton } from "../../shared/CopyButton.ts";
import { brandMark } from "../../shared/parts.ts";
import { CARD, ERROR, FAILURE, HINT, INPUT, LABEL, SUCCESS, WARNING } from "../../shared/styles.ts";
import { ServerAddress, SetupApi } from "../services/SetupApi.ts";

const Secret = Schema.Redacted(Schema.String);

/** The steps, in order. */
const Step = Schema.Literals(["key", "account", "extension", "done"]);

/** What each step is called in the progress indicator. */
const STEPS: ReadonlyArray<{ readonly step: typeof Step.Type; readonly label: string }> = [
  { step: "key", label: "Setup key" },
  { step: "account", label: "Admin" },
  { step: "extension", label: "Extension" },
  { step: "done", label: "Done" },
];

/** The browser extension's key is named this unless the person chooses another name. */
const DEFAULT_KEY_NAME = "browser";

/** The command that prints the key, for a Docker install. */
export const LOGS_COMMAND = "docker compose logs hoard";

/** The command that makes the first admin without this page, for a Docker install. */
export const ADMIN_COMMAND = "docker compose exec hoard hoard admin set <username>";

/** Rules of the setup key step. */
export const SetupKeyValidation = Validation.make(
  { setupKey: { value: Secret, required: "Paste the setup key" } },
  { mode: "onBlur" },
);

/** Rules of the account step; the server applies the same ones. */
export const AccountValidation = Validation.make(
  {
    username: {
      required: "Choose a username",
      rules: [
        [
          (username) => usernameProblem(username.trim()) === null,
          "Use letters, digits, dots, dashes or underscores, starting with a letter or digit, at most 64 characters",
        ],
      ],
    },
    password: {
      value: Secret,
      required: "Choose a password",
      rules: [
        [
          (password) => [...Redacted.value(password)].length >= PASSWORD.minLength,
          `Use at least ${PASSWORD.minLength} characters`,
        ],
        [
          (password) =>
            new TextEncoder().encode(Redacted.value(password)).length <= PASSWORD.maxBytes,
          `Use at most ${PASSWORD.maxBytes} bytes`,
        ],
      ],
    },
    confirm: {
      value: Secret,
      required: "Repeat the password",
      rules: [
        [(confirm, values) => Equal.equals(confirm, values.password), "The passwords do not match"],
      ],
    },
  },
  { mode: "onBlur" },
);

const AccountField = Schema.Literals(["username", "password", "confirm"]);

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

/** Makes the first admin. The key, the password and the answer never leave the message. */
export class SetUp extends Command.Service<SetUp>()("setup/SetUp", {
  args: { setupKey: Secret, username: Schema.String, password: Secret },
  success: SetupMessage,
}) {
  /** Runs through {@link SetupApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SetupApi;
      return ({ setupKey, username, password }) =>
        api.setUp(setupKey, username, password).pipe(
          Effect.match({
            onSuccess: (made) => SetupMessage.SucceededSetUp({ username: made }),
            onFailure: (error) =>
              error._tag === "WrongSetupKey"
                ? SetupMessage.RejectedKey({ reason: error.reason })
                : SetupMessage.FailedSetUp({ status: error.status, reason: error.reason }),
          }),
        );
    }),
  );
}

/** Makes the extension's key through the admin's new session. */
export class MakeExtensionKey extends Command.Service<MakeExtensionKey>()("setup/MakeKey", {
  args: { name: Schema.String },
  success: SetupMessage,
  invalidates: () => [ListKeys],
}) {
  /** Runs through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return ({ name }) =>
        api.create(name).pipe(
          Effect.match({
            onSuccess: ({ key, secret }) =>
              SetupMessage.SucceededMakeKey({ name: key.name, secret: Redacted.make(secret) }),
            onFailure: ({ status, reason }) => SetupMessage.FailedMakeKey({ status, reason }),
          }),
        );
    }),
  );
}

/** Ends the wizard: the session the setup made becomes the dashboard's, with no second sign-in. */
export class FinishSetup extends Command.Service<FinishSetup>()("setup/FinishSetup", {
  args: { username: Schema.String },
  success: SetupMessage,
  invalidates: () => [GetSession],
  writes: (_, { username }) => [GetSession.set({}, SessionState.SignedIn({ username }))],
}) {
  /** Nothing to run: the write is the work. */
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.succeed(SetupMessage.FinishedSetup())),
  );
}

/** The key in an address fragment such as `#key=abc`, or `null`. */
export const keyFromFragment = (hash: string): string | null => {
  const key = new URLSearchParams(hash.replace(/^#/, "")).get("key");
  return key === null || key === "" ? null : key;
};

const Model = Schema.Struct({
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

const emptySecret = Redacted.make("");
const blankKey = SetupKeyValidation.init({ setupKey: emptySecret });
const blankAccount = (username: string) =>
  AccountValidation.init({ username, password: emptySecret, confirm: emptySecret });
const blankName = KeyNameValidation.init({ name: DEFAULT_KEY_NAME });

/** Roots of the forms, to focus their first invalid field. */
const KeyFormRef = Html.ref("SetupKeyForm", "form");
const AccountFormRef = Html.ref("SetupAccountForm", "form");
const NameFormRef = Html.ref("SetupNameForm", "form");
/** The step's heading: focus moves here when the step changes, so the change is announced. */
const StepHeading = Html.ref("SetupStepHeading", "h1");

type H = Html.H<typeof SetupMessage.Type>;

/** Draws the field's first error, always in the page so screen readers hear it appear. */
const fieldError = (h: H, name: string, errors: ReadonlyArray<string>) =>
  h.p
    .class(ERROR)
    .attr("id", h.id(`${name}-error`))
    .children(errors[0] ?? null);

/** A code line with its copy button. */
const copyable = (h: H, text: string, what: string, id: string) =>
  h.div
    .class(
      "flex items-start gap-2 rounded-lg border border-slate-300 bg-slate-100 p-2 pl-3 dark:border-slate-700 dark:bg-slate-950",
    )
    .children(
      h.code
        .class("min-w-0 flex-1 self-center font-mono text-sm break-all select-all")
        .attr("id", h.id(id))
        .children(text),
      CopyButton(h, { key: `copy-${id}`, props: { text: Redacted.make(text), what } }),
    );

/** The progress indicator: one segment per step, the current one named in words. */
const progress = (h: H, current: typeof Step.Type) => {
  const index = STEPS.findIndex((entry) => entry.step === current);
  return h.nav
    .class("w-full max-w-xl")
    .attr("aria-label", "Setup progress")
    .children(
      h.p
        .class("mb-2 flex items-baseline justify-between text-sm")
        .children(
          h.span.class("font-medium").children(`Step ${index + 1} of ${STEPS.length}`),
          h.span.class(HINT).children(STEPS[index]?.label ?? ""),
        ),
      h.ol.class("grid grid-cols-4 gap-2").children(
        STEPS.map(({ step, label }, position) => {
          const reached = position <= index;
          const finished = position < index;
          return h.li
            .key(step)
            .attr("aria-current", step === current ? "step" : undefined)
            .class("min-w-0")
            .children(
              h.span
                .class(
                  `block h-1.5 rounded-full ${
                    reached
                      ? "bg-emerald-700 dark:bg-emerald-400"
                      : "bg-slate-300 dark:bg-slate-700"
                  }`,
                )
                .attr("aria-hidden", "true"),
              h.span
                .class(
                  `mt-1.5 flex items-center gap-1 text-xs ${
                    step === current
                      ? "font-semibold text-slate-950 dark:text-white"
                      : "text-slate-600 dark:text-slate-400"
                  }`,
                )
                .children(
                  finished ? icon(h, "check", { size: "size-3.5" }) : null,
                  h.span.class("truncate").children(label),
                  finished ? h.span.class("sr-only").children("(done)") : null,
                ),
            );
        }),
      ),
    );
};

/** A step's heading, focused when the step opens. */
const heading = (h: H, id: string, text: string) =>
  h.h1
    .ref(StepHeading)
    .class("text-xl font-semibold outline-none")
    .attrs({ id: h.id(id), tabindex: "-1" })
    .children(text);

/** Step 1: the setup key. */
const keyStep = (h: H, model: typeof Model.Type) => {
  const field = SetupKeyValidation.validate(model.keyForm).fields.setupKey;
  return h.div.children(
    heading(h, "title-key", "Set up Hoard"),
    h.p
      .class("mt-2 text-sm")
      .children(
        "No admin exists yet. To show that you run this server, paste the setup key it printed when it started.",
      ),
    model.keyError === null
      ? null
      : h.p
          .class(`mt-4 ${FAILURE}`)
          .attrs({ id: h.id("setup-key-server-error"), role: "alert" })
          .children(model.keyError),
    h.div
      .class("mt-4 space-y-2 text-sm")
      .children(
        h.p.class("font-medium").children("Where to find the key"),
        h.p.class(HINT).children("In the server's log. With Docker, run:"),
        copyable(h, LOGS_COMMAND, "log command", "logs-command"),
        h.p
          .class(HINT)
          .children("Or in the file setup-key beside the database (/data/setup-key with Docker)."),
      ),
    h.form
      .ref(KeyFormRef)
      .class("mt-6 space-y-5")
      .attrs({ novalidate: "", "aria-labelledby": h.id("title-key") })
      .on("submit", SetupMessage.SubmittedKey())
      .children(
        h.div.class("space-y-1.5").children(
          h.label.class(LABEL).attr("for", h.id("setup-key")).children("Setup key"),
          h.input
            .class(`${INPUT} font-mono`)
            .attrs({
              id: h.id("setup-key"),
              name: "setup-key",
              type: "text",
              required: "",
              autocomplete: "off",
              autocapitalize: "none",
              autocorrect: "off",
              spellcheck: "false",
              enterkeyhint: "next",
              "aria-invalid":
                field._tag === "Invalid" || model.keyError !== null ? "true" : undefined,
              // The server's refusal is named too, so the field says why it is invalid.
              "aria-describedby": [
                h.id("setup-key-hint"),
                h.id("setup-key-error"),
                ...(model.keyError === null ? [] : [h.id("setup-key-server-error")]),
              ].join(" "),
            })
            .value(Redacted.value(field.value))
            .on("input", ({ value }) => SetupMessage.ChangedKey({ value: Redacted.make(value) }))
            .on("blur", SetupMessage.LeftKey()),
          h.p
            .class(HINT)
            .attr("id", h.id("setup-key-hint"))
            .children(
              model.prefilled
                ? "Filled in from the link you opened. It is kept in this page only."
                : "It is kept in this page only, and works until the server restarts or setup is done.",
            ),
          fieldError(h, "setup-key", field._tag === "Invalid" ? field.errors : []),
        ),
        button(h, {
          kind: "icon-text",
          tone: "primary",
          type: "submit",
          label: "Next: admin account",
          icon: "next",
          className: "w-full",
        }),
      ),
    h.p
      .class(`mt-6 ${HINT}`)
      .children(
        "Prefer the terminal? ",
        h.code.class("font-mono break-words").children(ADMIN_COMMAND),
        " makes the first admin too; then reload this page.",
      ),
  );
};

/** Step 2: the admin account. */
const accountStep = (h: H, model: typeof Model.Type) => {
  const { fields } = AccountValidation.validate(model.account);
  const invalid = (name: typeof AccountField.Type) => fields[name]._tag === "Invalid";
  const errors = (name: typeof AccountField.Type) => {
    const field = fields[name];
    return field._tag === "Invalid" ? field.errors : [];
  };
  const passwordType = model.showPassword ? "text" : "password";
  const passwordAttrs = {
    type: passwordType,
    required: "",
    autocomplete: "new-password",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    readonly: model.submitting ? "" : undefined,
  };
  return h.div.children(
    heading(h, "title-account", "Create the admin account"),
    h.p
      .class("mt-2 text-sm")
      .children("You will sign in to the dashboard with this username and password."),
    h.form
      .ref(AccountFormRef)
      .class("mt-6 space-y-5")
      .attrs({ novalidate: "", "aria-labelledby": h.id("title-account") })
      .on("submit", SetupMessage.SubmittedAccount())
      .children(
        h.div.class("space-y-1.5").children(
          h.label.class(LABEL).attr("for", h.id("username")).children("Username"),
          h.input
            .class(INPUT)
            .attrs({
              id: h.id("username"),
              name: "username",
              type: "text",
              required: "",
              autocomplete: "username",
              autocapitalize: "none",
              autocorrect: "off",
              spellcheck: "false",
              enterkeyhint: "next",
              readonly: model.submitting ? "" : undefined,
              "aria-invalid": invalid("username") ? "true" : undefined,
              "aria-describedby": h.id("username-error"),
            })
            .value(fields.username.value)
            .on("input", ({ value }) => SetupMessage.ChangedUsername({ value }))
            .on("blur", SetupMessage.LeftField({ name: "username" })),
          fieldError(h, "username", errors("username")),
        ),
        h.div.class("space-y-1.5").children(
          h.label.class(LABEL).attr("for", h.id("new-password")).children("Password"),
          h.div.class("flex gap-2").children(
            h.input
              .class(INPUT)
              .attrs({
                ...passwordAttrs,
                id: h.id("new-password"),
                name: "new-password",
                enterkeyhint: "next",
                "aria-invalid": invalid("password") ? "true" : undefined,
                "aria-describedby": `${h.id("password-hint")} ${h.id("password-error")}`,
              })
              .value(Redacted.value(fields.password.value))
              .on("input", ({ value }) =>
                SetupMessage.ChangedPassword({ value: Redacted.make(value) }),
              )
              .on("blur", SetupMessage.LeftField({ name: "password" })),
            // One name, its state in `aria-pressed`, the glyph following it.
            button(h, {
              kind: "icon",
              label: "Show passwords",
              icon: model.showPassword ? "hide" : "show",
              pressed: model.showPassword,
              onClick: SetupMessage.ToggledShowPassword(),
            }),
          ),
          h.p
            .class(HINT)
            .attr("id", h.id("password-hint"))
            .children(`At least ${PASSWORD.minLength} characters.`),
          fieldError(h, "password", errors("password")),
        ),
        h.div.class("space-y-1.5").children(
          h.label
            .class(LABEL)
            .attr("for", h.id("confirm-password"))
            .children("Repeat the password"),
          h.input
            .class(INPUT)
            .attrs({
              ...passwordAttrs,
              id: h.id("confirm-password"),
              name: "confirm-password",
              enterkeyhint: "done",
              "aria-invalid": invalid("confirm") ? "true" : undefined,
              "aria-describedby": h.id("confirm-error"),
            })
            .value(Redacted.value(fields.confirm.value))
            .on("input", ({ value }) =>
              SetupMessage.ChangedConfirm({ value: Redacted.make(value) }),
            )
            .on("blur", SetupMessage.LeftField({ name: "confirm" })),
          fieldError(h, "confirm", errors("confirm")),
        ),
        // Always in the page, so screen readers hear what appears in it.
        h.div
          .attr("role", "alert")
          .children(
            model.accountError === null ? null : h.p.class(FAILURE).children(model.accountError),
          ),
        h.div
          .class("flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between")
          .children(
            button(h, {
              kind: "text",
              label: "Back",
              disabled: model.submitting,
              onClick: SetupMessage.ClickedBack(),
            }),
            button(h, {
              kind: "icon-text",
              tone: "primary",
              type: "submit",
              label: "Create admin account",
              busyLabel: "Creating…",
              icon: "verified",
              busy: model.submitting,
            }),
          ),
      ),
  );
};

/** Step 3: the extension's key, optional. */
const extensionStep = (h: H, model: typeof Model.Type) => {
  const field = KeyNameValidation.validate(model.nameForm).fields.name;
  const { made } = model;
  return h.div.children(
    heading(h, "title-extension", "A key for your browser"),
    made === null
      ? h.p
          .class("mt-2 text-sm")
          .children(
            "Optional. The Hoard extension signs in to this server with an API key. Make one now, or skip and make it later on the API keys page.",
          )
      : null,
    made === null
      ? h.form
          .ref(NameFormRef)
          .class("mt-6 space-y-5")
          .attrs({ novalidate: "", "aria-labelledby": h.id("title-extension") })
          .on("submit", SetupMessage.SubmittedExtension())
          .children(
            h.div.class("space-y-1.5").children(
              h.label.class(LABEL).attr("for", h.id("key-name")).children("Key name"),
              h.input
                .class(`${INPUT} font-mono`)
                .attrs({
                  id: h.id("key-name"),
                  name: "key-name",
                  type: "text",
                  required: "",
                  maxlength: "64",
                  autocomplete: "off",
                  autocapitalize: "none",
                  autocorrect: "off",
                  spellcheck: "false",
                  enterkeyhint: "done",
                  readonly: model.making ? "" : undefined,
                  "aria-invalid": field._tag === "Invalid" ? "true" : undefined,
                  "aria-describedby": h.id("key-name-error"),
                })
                .value(field.value)
                .on("input", ({ value }) => SetupMessage.ChangedKeyName({ value }))
                .on("blur", SetupMessage.LeftKeyName()),
              fieldError(h, "key-name", field._tag === "Invalid" ? field.errors : []),
            ),
            h.div
              .attr("role", "alert")
              .children(
                model.makeError === null ? null : h.p.class(FAILURE).children(model.makeError),
              ),
            h.div
              .class("flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between")
              .children(
                button(h, {
                  kind: "text",
                  label: "Skip for now",
                  disabled: model.making,
                  onClick: SetupMessage.ClickedSkip(),
                }),
                button(h, {
                  kind: "icon-text",
                  tone: "primary",
                  type: "submit",
                  label: "Make key",
                  busyLabel: "Making…",
                  icon: "key",
                  busy: model.making,
                }),
              ),
          )
      : h.div.class("mt-6 space-y-5").children(
          h.p
            .class(WARNING)
            .children(
              `Key ${made.name} is ready. Copy it now: you will not see it again. Paste it, and the address below, into the extension's settings.`,
            ),
          h.div
            .class("space-y-1.5")
            .children(
              h.p.class(LABEL).children("API key"),
              copyable(h, Redacted.value(made.secret), "API key", "api-key"),
            ),
          h.div
            .class("space-y-1.5")
            .children(
              h.p.class(LABEL).children("Server address"),
              copyable(h, model.address, "server address", "address"),
            ),
          h.div.class("flex justify-end").children(
            button(h, {
              kind: "icon-text",
              tone: "primary",
              label: "I copied them, continue",
              icon: "next",
              onClick: SetupMessage.ClickedContinue(),
            }),
          ),
        ),
  );
};

/** Step 4: what was made, and the way into the dashboard. */
const doneStep = (h: H, model: typeof Model.Type) =>
  h.div.children(
    heading(h, "title-done", "Hoard is ready"),
    h.p.class(`mt-4 ${SUCCESS}`).children(`You are signed in as ${model.username ?? "the admin"}.`),
    h.ul
      .class("mt-4 space-y-2 text-sm")
      .children(
        h.li.children(
          "Admin account: ",
          h.strong.class("font-medium").children(model.username ?? ""),
        ),
        h.li.children(
          "Browser key: ",
          model.madeName === null
            ? h.span.class(HINT).children("skipped. Make one any time on the API keys page.")
            : h.strong.class("font-mono font-medium").children(model.madeName),
        ),
      ),
    // The only way on from here, so it says what it does as well as showing it.
    button(h, {
      kind: "icon-text",
      tone: "primary",
      label: "Open the dashboard",
      busyLabel: "Opening…",
      icon: "next",
      busy: model.finishing,
      onClick: SetupMessage.ClickedFinish(),
      className: "mt-6 w-full",
    }),
  );

/** Focuses the step's heading once the step is drawn. */
const focusStep = HtmlCommand.focus(StepHeading, () => SetupMessage.FocusedStep());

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
    ReadAddress: ($, { setupKey, address }) =>
      setupKey !== null &&
      Redacted.value(SetupKeyValidation.validate($.model.keyForm).fields.setupKey.value) === ""
        ? $.evolve({
            address,
            prefilled: true,
            keyForm: SetupKeyValidation.change("setupKey", setupKey),
          })
        : $.evolve({ address }),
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
                  setupKey: SetupKeyValidation.validate($.model.keyForm).fields.setupKey.value,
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
        h.div
          .class(`${CARD} w-full max-w-xl p-6 sm:p-8`)
          .children(
            model.step === "key"
              ? keyStep(h, model)
              : model.step === "account"
                ? accountStep(h, model)
                : model.step === "extension"
                  ? extensionStep(h, model)
                  : doneStep(h, model),
          ),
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
