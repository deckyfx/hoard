/** The question before a cancel, for one download or several. */
import { confirmDialog } from "../../../ui/Dialog.ts";
import { DownloadsMessage, type H, type Model } from "../components/model.ts";

/** What the dialog asks, by how many downloads it cancels. */
export const cancelWords = (confirming: NonNullable<Model["confirming"]>) => {
  const many = confirming.ids.length > 1;
  return {
    title: many ? `Cancel ${confirming.ids.length} downloads?` : "Cancel this download?",
    text: many
      ? "They stop, and their partly downloaded files are deleted. This can't be undone."
      : `${confirming.names[0] ?? ""} stops, and its partly downloaded file is deleted. This can't be undone.`,
    confirm: many ? "Cancel downloads" : "Cancel download",
    many,
  };
};

/** The dialog; it stays in the page, closed, while nothing waits for a yes. */
export const cancelDialog = (h: H, confirming: Model["confirming"]) => {
  const words = confirming === null ? null : cancelWords(confirming);
  return confirmDialog(h, {
    titleId: h.id("cancel-title"),
    title: words?.title ?? "Cancel this download?",
    open: confirming !== null,
    confirm: {
      label: words?.confirm ?? "Cancel download",
      icon: "cancel",
      onClick: DownloadsMessage.ConfirmedCancel(),
    },
    keep: "Keep downloading",
    onClose: DownloadsMessage.ClosedCancelDialog(),
    body: [
      h.p
        .key("text")
        .class("mt-2 text-sm break-words")
        .children(words?.text ?? null),
      words?.many === true && confirming !== null
        ? h.ul
            .key("names")
            .class(
              "mt-3 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm text-slate-600 dark:text-slate-300",
            )
            .children(
              confirming.names.map((name, index) =>
                h.li.key(`${index}`).class("break-all").children(name),
              ),
            )
        : null,
    ],
  });
};
