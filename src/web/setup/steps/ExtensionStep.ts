/** Step 3: the extension's key, optional. */
import { Redacted } from "effect";

import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { INPUT, LABEL } from "../../../ui/tokens.ts";
import { KeyValidation as KeyNameValidation } from "../../keys/rules.ts";
import { copyable } from "../../shared/Copyable.ts";
import { type H, type Model, NameFormRef, SetupMessage } from "../components/model.ts";
import { heading } from "./Progress.ts";

/** Before a key is made: its name, or skip. */
const nameForm = (h: H, model: Model) => {
  const state = KeyNameValidation.validate(model.nameForm).fields.name;
  return h.form
    .ref(NameFormRef)
    .class("mt-6 space-y-5")
    .attrs({ novalidate: "", "aria-labelledby": h.id("title-extension") })
    .on("submit", SetupMessage.SubmittedExtension())
    .children(
      field(h, {
        name: "key-name",
        label: "Key name",
        error: firstError(state),
        control: (wiring) =>
          h.input
            .class(`${INPUT} font-mono`)
            .attrs({
              ...wiring,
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
            })
            .value(state.value)
            .on("input", ({ value }) => SetupMessage.ChangedKeyName({ value }))
            .on("blur", SetupMessage.LeftKeyName()),
      }),
      liveRegion(h, "alert").children(
        model.makeError === null ? null : Notice(h, "danger").children(model.makeError),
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
    );
};

/** Once made: the key and the address to copy, shown this once. */
const madeKey = (h: H, made: NonNullable<Model["made"]>, address: string) =>
  h.div.class("mt-6 space-y-5").children(
    Notice(h, "warning").children(
      `Key ${made.name} is ready. Copy it now: you will not see it again. Paste it, and the address below, into the extension's settings.`,
    ),
    h.div.class("space-y-1.5").children(
      h.p.class(LABEL).children("API key"),
      copyable(h, {
        id: h.id("api-key"),
        key: "copy-api-key",
        text: made.secret,
        shown: Redacted.value(made.secret),
        what: "API key",
      }),
    ),
    h.div.class("space-y-1.5").children(
      h.p.class(LABEL).children("Server address"),
      copyable(h, {
        id: h.id("address"),
        key: "copy-address",
        text: Redacted.make(address),
        shown: address,
        what: "server address",
      }),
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
  );

/** The step. */
export const extensionStep = (h: H, model: Model) =>
  h.div.children(
    heading(h, "title-extension", "A key for your browser"),
    model.made === null
      ? h.p
          .class("mt-2 text-sm")
          .children(
            "Optional. The Hoard extension signs in to this server with an API key. Make one now, or skip and make it later on the API keys page.",
          )
      : null,
    model.made === null ? nameForm(h, model) : madeKey(h, model.made, model.address),
  );
