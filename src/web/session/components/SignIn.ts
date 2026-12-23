import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema, Validation, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { button } from "../../../ui/IconButton.ts";
import { brandMark } from "../../shared/parts.ts";
import { field, firstError } from "../../../ui/form.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT, INPUT } from "../../../ui/tokens.ts";
import { GetSession } from "../queries/GetSession.ts";
import { SessionApi, SessionState } from "../services/SessionApi.ts";

const Secret = Schema.Redacted(Schema.String);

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
    const shared = {
      required: "",
      autocapitalize: "none",
      autocorrect: "off",
      spellcheck: "false",
      readonly: model.signingIn ? "" : undefined,
    };
    return page(
      h,
      "max-w-md",
      h.h1.class("text-xl font-semibold").attr("id", h.id("title")).children("Sign in"),
      h.p.class(`mt-1 ${HINT}`).children("Use the admin account made on the server."),
      h.props.expired
        ? Notice(h, "warning", { className: "mt-4" }).children(
            "Your sign-in ended. Sign in again to go on.",
          )
        : null,
      h.form
        .ref(SignInFormRef)
        .class("mt-6 space-y-5")
        .attrs({ novalidate: "", "aria-labelledby": h.id("title") })
        .on("submit", SignInMessage.SubmittedForm())
        .children(
          field(h, {
            name: "username",
            id: "username",
            label: "Username",
            error: firstError(fields.username),
            control: (wiring) =>
              h.input
                .class(INPUT)
                .attrs({
                  ...wiring,
                  ...shared,
                  name: "username",
                  type: "text",
                  autocomplete: "username",
                  enterkeyhint: "next",
                })
                .value(fields.username.value)
                .on("input", ({ value }) => SignInMessage.ChangedUsername({ value }))
                .on("blur", SignInMessage.LeftField({ name: "username" })),
          }),
          field(h, {
            name: "password",
            id: "current-password",
            label: "Password",
            error: firstError(fields.password),
            control: (wiring) =>
              h.div.class("flex gap-2").children(
                h.input
                  .class(INPUT)
                  .attrs({
                    ...wiring,
                    ...shared,
                    name: "password",
                    type: model.showPassword ? "text" : "password",
                    autocomplete: "current-password",
                    enterkeyhint: "go",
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
          }),
          // Always in the page, so screen readers hear what appears in it.
          liveRegion(h, "alert").children(
            model.error === null ? null : Notice(h, "danger").children(model.error),
          ),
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
