/** Step 2: the admin account. */
import { Redacted } from "effect";

import { PASSWORD } from "../../../domain/Auth.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { INPUT } from "../../../ui/tokens.ts";
import { AccountFormRef, type H, type Model, SetupMessage } from "../components/model.ts";
import { AccountValidation } from "../validation.ts";
import { heading } from "./Progress.ts";

/** The step: a username, a password twice, and the server's answer. */
export const accountStep = (h: H, model: Model) => {
  const { fields } = AccountValidation.validate(model.account);
  const passwordAttrs = {
    type: model.showPassword ? "text" : "password",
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
        field(h, {
          name: "username",
          label: "Username",
          error: firstError(fields.username),
          control: (wiring) =>
            h.input
              .class(INPUT)
              .attrs({
                ...wiring,
                name: "username",
                type: "text",
                required: "",
                autocomplete: "username",
                autocapitalize: "none",
                autocorrect: "off",
                spellcheck: "false",
                enterkeyhint: "next",
                readonly: model.submitting ? "" : undefined,
              })
              .value(fields.username.value)
              .on("input", ({ value }) => SetupMessage.ChangedUsername({ value }))
              .on("blur", SetupMessage.LeftField({ name: "username" })),
        }),
        field(h, {
          name: "password",
          id: h.id("new-password"),
          label: "Password",
          hint: `At least ${PASSWORD.minLength} characters.`,
          error: firstError(fields.password),
          control: (wiring) =>
            h.div.class("flex gap-2").children(
              h.input
                .class(INPUT)
                .attrs({ ...wiring, ...passwordAttrs, name: "new-password", enterkeyhint: "next" })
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
        }),
        field(h, {
          name: "confirm",
          id: h.id("confirm-password"),
          label: "Repeat the password",
          error: firstError(fields.confirm),
          control: (wiring) =>
            h.input
              .class(INPUT)
              .attrs({
                ...wiring,
                ...passwordAttrs,
                name: "confirm-password",
                enterkeyhint: "done",
              })
              .value(Redacted.value(fields.confirm.value))
              .on("input", ({ value }) =>
                SetupMessage.ChangedConfirm({ value: Redacted.make(value) }),
              )
              .on("blur", SetupMessage.LeftField({ name: "confirm" })),
        }),
        // Always in the page, so screen readers hear what appears in it.
        liveRegion(h, "alert").children(
          model.accountError === null ? null : Notice(h, "danger").children(model.accountError),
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
