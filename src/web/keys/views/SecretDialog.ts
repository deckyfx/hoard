/** The new key's secret, shown once. */
import { Redacted } from "effect";

import { dialogActions, dialogTitle, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { LABEL } from "../../../ui/tokens.ts";
import { copyable } from "../../shared/Copyable.ts";
import { type H, KeysMessage, type KeysModel } from "../components/model.ts";

/**
 * The dialog. Closed only by its button, so it is not lost to a stray Escape;
 * the secret leaves the page with it.
 */
export const secretDialog = (h: H, created: KeysModel["created"]) =>
  modalDialog(h, {
    titleId: h.id("secret-title"),
    // Drawn with the secret, so a closed dialog holds nothing of the key.
    title: null,
    open: created !== null,
    onClose: null,
    describedBy: h.id("secret-note"),
  }).children(
    created === null
      ? null
      : h.div.children(
          // No Close button: only the explicit answer below ends it.
          dialogTitle(h, h.id("secret-title"), `Key ${created.name} is ready`, null),
          Notice(h, "warning", { className: "mt-3" })
            .attr("id", h.id("secret-note"))
            .children(
              "Copy it now: you will not see it again. Paste it into the extension's settings, or your script.",
            ),
          h.p.class(`${LABEL} mt-4`).attr("id", h.id("secret-label")).children("API key"),
          copyable(h, {
            id: h.id("secret"),
            labelledBy: h.id("secret-label"),
            text: created.secret,
            shown: Redacted.value(created.secret),
            what: "API key",
            className: "mt-1.5",
          }),
          dialogActions(h).children(
            button(h, {
              kind: "icon-text",
              tone: "primary",
              label: "Done, I copied it",
              icon: "check",
              onClick: KeysMessage.ClosedSecretDialog(),
            }),
          ),
        ),
  );
