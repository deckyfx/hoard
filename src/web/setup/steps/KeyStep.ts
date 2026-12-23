/** Step 1: the setup key. */
import { Redacted } from "effect";

import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { copyable } from "../../shared/Copyable.ts";
import {
  ADMIN_COMMAND,
  type H,
  KeyFormRef,
  LOGS_COMMAND,
  type Model,
  SetupMessage,
} from "../components/model.ts";
import { SetupKeyValidation } from "../validation.ts";
import { heading } from "./Progress.ts";

/** The step: where the key is, its field, and the terminal's way around the wizard. */
export const keyStep = (h: H, model: Model) => {
  const state = SetupKeyValidation.validate(model.keyForm).fields.setupKey;
  return h.div.children(
    heading(h, "title-key", "Set up Hoard"),
    h.p
      .class("mt-2 text-sm")
      .children(
        "No admin exists yet. To show that you run this server, paste the setup key it printed when it started.",
      ),
    model.keyError === null
      ? null
      : Notice(h, "danger", { announce: true, className: "mt-4" })
          .attr("id", h.id("setup-key-server-error"))
          .children(model.keyError),
    h.div.class("mt-4 space-y-2 text-sm").children(
      h.p.class("font-medium").children("Where to find the key"),
      h.p.class(HINT).children("In the server's log. With Docker, run:"),
      copyable(h, {
        id: h.id("logs-command"),
        key: "copy-logs-command",
        text: Redacted.make(LOGS_COMMAND),
        shown: LOGS_COMMAND,
        what: "log command",
      }),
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
        field(h, {
          name: "setup-key",
          label: "Setup key",
          hint: model.prefilled
            ? "Filled in from the link you opened. It is kept in this page only."
            : "It is kept in this page only, and works until the server restarts or setup is done.",
          error: firstError(state),
          // The server's refusal is named too, so the field says why it is invalid.
          invalid: state._tag === "Invalid" || model.keyError !== null,
          describedBy: model.keyError === null ? [] : [h.id("setup-key-server-error")],
          control: (wiring) =>
            h.input
              .class(`${INPUT} font-mono`)
              .attrs({
                ...wiring,
                name: "setup-key",
                type: "text",
                required: "",
                autocomplete: "off",
                autocapitalize: "none",
                autocorrect: "off",
                spellcheck: "false",
                enterkeyhint: "next",
              })
              .value(Redacted.value(state.value))
              .on("input", ({ value }) => SetupMessage.ChangedKey({ value: Redacted.make(value) }))
              .on("blur", SetupMessage.LeftKey()),
        }),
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
