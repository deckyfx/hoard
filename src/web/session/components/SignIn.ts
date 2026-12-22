import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema, Validation, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { button } from "../../../ui/IconButton.ts";
import { CopyButton } from "../../shared/CopyButton.ts";
import { brandMark } from "../../shared/parts.ts";
import { CARD, ERROR, FAILURE, HINT, INPUT, LABEL, WARNING } from "../../shared/styles.ts";
import { GetSession, RecheckSession } from "../queries/GetSession.ts";
import { SessionApi, SessionState } from "../services/SessionApi.ts";

const Secret = Schema.Redacted(Schema.String);

/** The command that makes the first admin, for a Docker install. */
export const ADMIN_COMMAND = "docker compose exec hoard hoard admin set <username>";

/** The command as the copy button takes it, made once so each render passes the same value. */
const ADMIN_COMMAND_TEXT = Redacted.make(ADMIN_COMMAND);

/** The page around a first-screen card: full width, the card in the middle. */
const page = <M, R>(h: Html.H<M>, width: string, ...children: ReadonlyArray<View.Input<M, R>>) =>
  h.main
    .class(
      "flex min-h-dvh w-full flex-col items-center justify-center gap-6 bg-slate-50 px-4 py-10 dark:bg-slate-950",
    )
    .children(
      h.div
        .class("flex items-center gap-3")
        .children(
          brandMark(h, "size-10"),
          h.span.class("text-2xl font-semibold tracking-tight").children("Hoard"),
        ),
      h.div.class(`${CARD} w-full ${width} p-6 sm:p-8`).children(...children),
    );

/** Facts the first-run panel reacts to. */
export const FirstRunMessage = UiSchema.TaggedEnum({ ClickedCheckAgain: {} });

/** Shown while no admin exists: how to make one. */
export const FirstRunNoDeps = Html.component({
  name: "FirstRun",
  model: Schema.Null,
  message: FirstRunMessage,
}).make({
  init: () => null,
  update: { ClickedCheckAgain: ($) => $.run(RecheckSession.make()) },
  view: (h) =>
    page(
      h,
      "max-w-xl",
      h.h1.class("text-xl font-semibold").children("Set up the first admin"),
      h.p
        .class("mt-2 text-sm")
        .children("No admin account yet. On the server, run this and choose a password:"),
      h.div
        .class(
          "mt-4 flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-100 p-2 pl-3 dark:border-slate-700 dark:bg-slate-950",
        )
        .children(
          h.code
            .class("min-w-0 flex-1 font-mono text-sm break-words")
            .attr("id", h.id("command"))
            .children(ADMIN_COMMAND),
          CopyButton(h, { props: { text: ADMIN_COMMAND_TEXT, what: "command" } }),
        ),
      h.p
        .class(`mt-3 ${HINT}`)
        .children(
          "Replace <username> with the name you will sign in with. Without Docker, run hoard admin set <username>.",
        ),
      // The only way on from here, so it says what it does as well as showing it.
      button(h, {
        kind: "icon-text",
        label: "I made it: check again",
        busyLabel: "Checking…",
        icon: "refresh",
        busy: h.isRunning(RecheckSession),
        onClick: FirstRunMessage.ClickedCheckAgain(),
        className: "mt-6 w-full",
      }),
    ),
});

/** The first-run panel with its Layers. */
export const FirstRun = FirstRunNoDeps.pipe(Component.provide(RecheckSession.layer));

/** Rules of the sign-in form. */
export const SignInValidation = Validation.make(
  {
    username: { required: "Enter your username" },
    password: { value: Secret, required: "Enter your password" },
  },
  { mode: "onBlur" },
);

const FieldName = Schema.Literals(["username", "password"]);

/** Facts the sign-in form reacts to. */
export const SignInMessage = UiSchema.TaggedEnum({
  ChangedUsername: { value: Schema.String },
  ChangedPassword: { value: Secret },
  LeftField: { name: FieldName },
  ToggledShowPassword: {},
  SubmittedForm: {},
  SucceededSignIn: { username: Schema.String },
  FailedSignIn: { reason: Schema.String },
});

/** What the form tells its parent. */
export const SignInEvents = UiSchema.TaggedEnum({ SignedIn: {} });

/** Signs in. A success stores the new session, which shows the dashboard. */
export class SignIn extends Command.Service<SignIn>()("session/SignIn", {
  args: { username: Schema.String, password: Secret },
  success: SignInMessage,
  // A failure asks again too, in case an admin was removed meanwhile.
  invalidates: () => [GetSession],
  writes: (message) =>
    message._tag === "SucceededSignIn"
      ? [GetSession.set({}, SessionState.SignedIn({ username: message.username }))]
      : [],
}) {
  /** Runs through {@link SessionApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SessionApi;
      return ({ username, password }) =>
        api.signIn(username, password).pipe(
          Effect.match({
            onSuccess: (username) => SignInMessage.SucceededSignIn({ username }),
            onFailure: ({ reason }) => SignInMessage.FailedSignIn({ reason }),
          }),
        );
    }),
  );
}

/** Root of the form, to focus its first invalid field. */
const SignInFormRef = Html.ref("SignInForm", "form");

const blank = SignInValidation.init({ username: "", password: Redacted.make("") });

/**
 * The sign-in form. Without its Layers, for tests. `expired` says that a
 * sign-in just ended, so the form says why it is back.
 */
export const SignInFormNoDeps = Html.component({
  name: "SignInForm",
  props: Schema.Struct({ expired: Schema.Boolean }),
  model: Schema.Struct({
    form: SignInValidation.State,
    showPassword: Schema.Boolean,
    signingIn: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SignInMessage,
  events: SignInEvents,
  // A saved `signingIn` would wait for a request that is not running after Back.
  restore: (model) => ({ ...model, signingIn: false }),
}).make({
  init: () => ({ form: blank, showPassword: false, signingIn: false, error: null }),
  update: {
    ChangedUsername: ($, { value }) =>
      $.evolve({ form: SignInValidation.change("username", value), error: null }),
    ChangedPassword: ($, { value }) =>
      $.evolve({ form: SignInValidation.change("password", value), error: null }),
    LeftField: ($, { name }) => $.evolve({ form: SignInValidation.blur(name) }),
    ToggledShowPassword: ($) => $.evolve({ showPassword: (show) => !show }),
    SubmittedForm: ($) => {
      const form = SignInValidation.submit($.model.form);
      return Option.match(SignInValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: SignInFormRef })),
        onSome: ({ username, password }) =>
          // One attempt at a time: a second submit would count as a second failure.
          $.model.signingIn
            ? $.model
            : $.evolve({ form: () => form, signingIn: true, error: null }).run(
                SignIn.make({ username: username.trim(), password }),
              ),
      });
    },
    // The password leaves the Model once it has done its job.
    SucceededSignIn: ($) =>
      $.set({ form: blank, showPassword: false, signingIn: false, error: null }).emit(
        SignInEvents.SignedIn(),
      ),
    FailedSignIn: ($, { reason }) => $.evolve({ signingIn: false, error: reason }),
  },
  view: (h, model) => {
    const { fields } = SignInValidation.validate(model.form);
    const invalid = (name: typeof FieldName.Type) => fields[name]._tag === "Invalid";
    const fieldError = (name: typeof FieldName.Type) => {
      const field = fields[name];
      return h.p
        .class(ERROR)
        .attr("id", h.id(`${name}-error`))
        .children(field._tag === "Invalid" ? field.errors[0] : null);
    };

    return page(
      h,
      "max-w-md",
      h.h1.class("text-xl font-semibold").attr("id", h.id("title")).children("Sign in"),
      h.p.class(`mt-1 ${HINT}`).children("Use the admin account made on the server."),
      h.props.expired
        ? h.p.class(`mt-4 ${WARNING}`).children("Your sign-in ended. Sign in again to go on.")
        : null,
      h.form
        .ref(SignInFormRef)
        .class("mt-6 space-y-5")
        .attrs({ novalidate: "", "aria-labelledby": h.id("title") })
        .on("submit", SignInMessage.SubmittedForm())
        .children(
          h.div.class("space-y-1.5").children(
            h.label.class(LABEL).attr("for", "username").children("Username"),
            h.input
              .class(INPUT)
              .attrs({
                id: "username",
                name: "username",
                type: "text",
                required: "",
                autocomplete: "username",
                autocapitalize: "none",
                autocorrect: "off",
                spellcheck: "false",
                enterkeyhint: "next",
                readonly: model.signingIn ? "" : undefined,
                "aria-invalid": invalid("username") ? "true" : undefined,
                "aria-describedby": h.id("username-error"),
              })
              .value(fields.username.value)
              .on("input", ({ value }) => SignInMessage.ChangedUsername({ value }))
              .on("blur", SignInMessage.LeftField({ name: "username" })),
            fieldError("username"),
          ),
          h.div.class("space-y-1.5").children(
            h.label.class(LABEL).attr("for", "current-password").children("Password"),
            h.div.class("flex gap-2").children(
              h.input
                .class(INPUT)
                .attrs({
                  id: "current-password",
                  name: "password",
                  type: model.showPassword ? "text" : "password",
                  required: "",
                  autocomplete: "current-password",
                  autocapitalize: "none",
                  autocorrect: "off",
                  spellcheck: "false",
                  enterkeyhint: "go",
                  readonly: model.signingIn ? "" : undefined,
                  "aria-invalid": invalid("password") ? "true" : undefined,
                  "aria-describedby": h.id("password-error"),
                })
                .value(Redacted.value(fields.password.value))
                .on("input", ({ value }) =>
                  SignInMessage.ChangedPassword({ value: Redacted.make(value) }),
                )
                .on("blur", SignInMessage.LeftField({ name: "password" })),
              // One name, its state in `aria-pressed`, the glyph following it.
              button(h, {
                kind: "icon",
                label: "Show password",
                icon: model.showPassword ? "hide" : "show",
                pressed: model.showPassword,
                onClick: SignInMessage.ToggledShowPassword(),
              }),
            ),
            fieldError("password"),
          ),
          // Always in the page, so screen readers hear what appears in it.
          h.div
            .attr("role", "alert")
            .children(model.error === null ? null : h.p.class(FAILURE).children(model.error)),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Sign in",
            busyLabel: "Signing in…",
            icon: "signIn",
            busy: model.signingIn,
            className: "w-full",
          }),
        ),
    );
  },
});

/** The sign-in form with its Layers. The root provides the Eden client. */
export const SignInForm = SignInFormNoDeps.pipe(
  Component.provide(SignIn.layer.pipe(Layer.provide(SessionApi.layer))),
);
