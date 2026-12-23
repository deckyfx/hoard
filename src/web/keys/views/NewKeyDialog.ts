/** The new key dialog: a name, and the server's refusal if any. */
import { Html } from "effect/ui/html";

import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { type H, KeysMessage, type KeysModel } from "../components/model.ts";
import { KeyValidation } from "../rules.ts";

/** Root of the new key form, to focus its field when invalid. */
export const KeyFormRef = Html.ref("KeyForm", "form");

/** The dialog; it stays in the page, closed, so its live region is ready before it speaks. */
export const newKeyDialog = (h: H, model: KeysModel) => {
  const state = KeyValidation.validate(model.form).fields.name;
  return modalDialog(h, {
    titleId: h.id("new-title"),
    title: "New key",
    open: model.naming,
    onClose: KeysMessage.ClosedNewKeyDialog(),
    describedBy: h.id("new-note"),
  }).children(
    h.p
      .class(`mt-1 ${HINT}`)
      .attr("id", h.id("new-note"))
      .children(
        "One key per browser or script, so each can be deleted alone. Name it after where it is used.",
      ),
    h.form
      .ref(KeyFormRef)
      .class("mt-4 space-y-4")
      .attrs({ novalidate: "", "aria-labelledby": h.id("new-title") })
      .on("submit", KeysMessage.SubmittedNewKey())
      .children(
        field(h, {
          name: "name",
          label: "Name",
          hint: "Up to 64 letters, digits, dots, dashes or underscores.",
          hintClass: `text-xs ${HINT}`,
          error: firstError(state),
          control: (wiring) =>
            h.input
              .class(`${INPUT} font-mono`)
              .attrs({
                ...wiring,
                name: "name",
                type: "text",
                required: "",
                maxlength: "64",
                autocomplete: "off",
                autocapitalize: "none",
                autocorrect: "off",
                enterkeyhint: "done",
                autofocus: "",
                spellcheck: "false",
                placeholder: "laptop",
                readonly: model.creating ? "" : undefined,
              })
              .value(state.value)
              .on("input", ({ value }) => KeysMessage.ChangedName({ value }))
              .on("blur", KeysMessage.LeftName()),
        }),
        // Always in the dialog, so screen readers hear a refusal as it appears.
        liveRegion(h, "status").children(
          model.notice._tag === "Refused"
            ? Notice(h, "danger").children(model.notice.reason)
            : null,
        ),
        dialogActions(h, "pt-2").children(
          button(h, { kind: "text", label: "Cancel", onClick: KeysMessage.ClosedNewKeyDialog() }),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Create key",
            busyLabel: "Creating…",
            icon: "key",
            busy: model.creating,
          }),
        ),
      ),
  );
};
