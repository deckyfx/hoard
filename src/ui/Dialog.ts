/**
 * Native modal dialogs for every page. The browser gives the inert page,
 * focus containment, Escape and focus return; `dialog.app` in `ui.css` gives
 * the look, and on a phone turns the dialog into a bottom sheet clear of the
 * home bar.
 *
 * - {@link modalDialog}: the frame, opened while `open` holds, with its title.
 * - {@link confirmDialog}: a question before something that can't be undone,
 *   with the safe answer focused.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { button } from "./IconButton.ts";
import type { IconName } from "./icons.ts";
import { DIALOG } from "./tokens.ts";

/**
 * A dialog's title with a Close button beside it. The heading is an `h1`: a
 * modal dialog is a page of its own. Without `close` the dialog ends only
 * through its own buttons.
 */
export const dialogTitle = <M>(h: Html.H<M>, id: string, title: string, close: M | null) =>
  h.div.class("flex items-start justify-between gap-4").children(
    h.h1.class("pt-1.5 text-lg font-semibold text-balance").attr("id", id).children(title),
    close === null
      ? null
      : button(h, {
          kind: "icon",
          // A page may hold several dialogs: each Close names its own tooltip.
          key: `close:${id}`,
          label: "Close",
          icon: "close",
          onClick: close,
          className: "-mt-1 -mr-2",
        }),
  );

/** What {@link modalDialog} draws. */
export interface ModalOptions<M> {
  /** The title's id, which names the dialog. */
  readonly titleId: string;
  /** `null` when the body draws the title itself, such as one that shows only while open. */
  readonly title: string | null;
  readonly open: boolean;
  /** Sent on Escape, on close and by the Close button; `null` for a dialog only its buttons end. */
  readonly onClose: M | null;
  /** The id of the text that describes the dialog. */
  readonly describedBy?: string;
  /** More classes on the dialog, such as one that sizes it. */
  readonly className?: string;
}

/**
 * A modal dialog with its title. It stays in the page while closed, so a live
 * region inside it is ready before it speaks. The root is the hole: chain
 * `.children(...)` for its body, after the title.
 */
export const modalDialog = <M>(h: Html.H<M>, options: ModalOptions<M>) => {
  const frame = h.dialog
    .class(options.className === undefined ? DIALOG : `${DIALOG} ${options.className}`)
    .attrs({ "aria-labelledby": options.titleId, "aria-describedby": options.describedBy })
    .modal(options.open);
  const closable =
    options.onClose === null
      ? frame
      : frame.on("cancel", options.onClose).on("close", options.onClose);
  return closable.children(
    options.title === null ? null : dialogTitle(h, options.titleId, options.title, options.onClose),
  );
};

/** The row of a dialog's buttons; a phone's sheet keeps it in sight. */
export const dialogActions = <M>(h: Html.H<M>, className = "mt-6") =>
  h.div.class(`sheet-actions ${className} flex flex-wrap justify-end gap-2`);

/** What {@link confirmDialog} asks. */
export interface ConfirmOptions<M, C extends View.Children<M>> {
  readonly titleId: string;
  readonly title: string;
  readonly open: boolean;
  /** The answer that goes ahead. */
  readonly confirm: {
    readonly label: string;
    readonly icon: IconName;
    readonly onClick: M;
    /** `danger` unless the action is harmless. */
    readonly tone?: "danger" | "primary";
  };
  /** The safe answer's words, such as `Keep key`. It is focused when the dialog opens. */
  readonly keep: string;
  /** Sent by the safe answer, Escape and the Close button. */
  readonly onClose: M;
  /** What the dialog says between its title and its buttons: text, a list, a checkbox. */
  readonly body: C;
}

/**
 * The question before something that can't be undone. The going-ahead answer
 * comes first, so the safe one never moves under the pointer, and the safe
 * one has the focus, so Enter does no harm.
 */
export const confirmDialog = <M, C extends View.Children<M>>(
  h: Html.H<M>,
  options: ConfirmOptions<M, C>,
) =>
  modalDialog(h, {
    titleId: options.titleId,
    title: options.title,
    open: options.open,
    onClose: options.onClose,
  }).children(
    options.body,
    dialogActions(h).children(
      button(h, {
        kind: "icon-text",
        tone: options.confirm.tone ?? "danger",
        label: options.confirm.label,
        icon: options.confirm.icon,
        onClick: options.confirm.onClick,
      }),
      button(h, { kind: "text", label: options.keep, autofocus: true, onClick: options.onClose }),
    ),
  );
