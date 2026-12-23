/** The question before a delete, with the key's unfinished downloads. */
import { confirmDialog } from "../../../ui/Dialog.ts";
import { Notice } from "../../../ui/Notice.ts";
import { plural } from "../../downloads/list.ts";
import { type H, KeysMessage } from "../components/model.ts";

/** What a delete leaves running, or `null` when nothing is. */
export const keepsRunning = (name: string, unfinished: number): string | null =>
  unfinished > 0
    ? `${name} has ${plural(unfinished, "unfinished download")}. ${
        unfinished === 1 ? "It" : "They"
      } will keep running.`
    : null;

/** The dialog; it stays in the page, closed, while no key waits for a yes. */
export const deleteDialog = (h: H, name: string | null, unfinished: number | null) => {
  const warning = name === null || unfinished === null ? null : keepsRunning(name, unfinished);
  return confirmDialog(h, {
    titleId: h.id("delete-title"),
    title: name === null ? "Delete key?" : `Delete ${name}?`,
    open: name !== null,
    confirm: { label: "Delete key", icon: "remove", onClick: KeysMessage.ConfirmedDelete() },
    keep: "Keep key",
    onClose: KeysMessage.ClosedDeleteDialog(),
    body: [
      h.p
        .key("text")
        .class("mt-2 text-sm")
        .children(
          "Whatever uses this key stops working at once. Its downloads keep its name. A new key can be made at any time.",
        ),
      warning === null
        ? null
        : Notice(h, "warning", { className: "mt-3" }).key("warning").children(warning),
    ],
  });
};
