/**
 * The question before a removal: one row's, the ticked rows' (Remove
 * selected…) or the whole view's (Clear list…). It counts what goes and offers
 * to delete the finished files too, unticked, so leaving the list never
 * deletes a file by accident.
 */
import { confirmDialog } from "../../../ui/Dialog.ts";
import { HINT } from "../../../ui/tokens.ts";
import { DownloadsMessage, type H, type Removal } from "../components/model.ts";
import { plural } from "../list.ts";

/** What the dialog says, by what it removes. */
export interface RemovalWords {
  readonly title: string;
  /** The numbers, or the one name. */
  readonly text: string;
  readonly confirm: string;
  readonly keep: string;
  /** The checkbox's words; `null` when nothing removed has a file to delete. */
  readonly deleteFiles: string | null;
  /** Which jobs the checkbox applies to, when not all of them. */
  readonly deleteHint: string | null;
  /** Several: their names are listed. */
  readonly many: boolean;
}

/**
 * The numbers of a bulk removal, as the question states them:
 * `12 jobs: 9 finished, 3 unfinished, which will be stopped.`
 */
export const removalSummary = (total: number, finished: number): string => {
  const unfinished = total - finished;
  if (unfinished === 0) return total === 1 ? "1 finished job." : `${total} jobs, all finished.`;
  if (finished === 0) {
    return total === 1
      ? "1 unfinished job, which will be stopped."
      : `${total} jobs, all unfinished, which will be stopped.`;
  }
  return `${total} jobs: ${finished} finished, ${unfinished} unfinished, which will be stopped.`;
};

/** What the dialog asks, by how many it removes and from where. */
export const removalWords = (removal: Removal): RemovalWords => {
  const total = removal.ids.length;
  const unfinished = total - removal.finished;
  if (removal.scope === "row") {
    const name = removal.names[0] ?? "";
    const finished = removal.finished > 0;
    return {
      title: "Remove this download?",
      text: finished
        ? `${name} leaves the list.`
        : `${name} is stopped and leaves the list. Its partly downloaded file is deleted.`,
      confirm: "Remove download",
      keep: "Keep download",
      deleteFiles: finished ? "Also delete the file from the server" : null,
      deleteHint: null,
      many: false,
    };
  }
  const deleteFiles =
    removal.finished === 0
      ? null
      : removal.finished === 1 && total === 1
        ? "Also delete the file from the server"
        : "Also delete their files from the server";
  return {
    title:
      removal.scope === "view"
        ? "Clear the list?"
        : `Remove ${plural(total, "selected download")}?`,
    text: `${removalSummary(total, removal.finished)}${
      unfinished > 0 ? " Partly downloaded files are deleted." : ""
    }`,
    confirm: removal.scope === "view" ? "Clear list" : `Remove ${plural(total, "download")}`,
    keep: total === 1 ? "Keep download" : "Keep downloads",
    deleteFiles,
    deleteHint:
      deleteFiles !== null && unfinished > 0
        ? `Only the ${plural(removal.finished, "finished job")} ${
            removal.finished === 1 ? "has a file" : "have files"
          } to delete.`
        : null,
    many: total > 1,
  };
};

/** The checkbox that also deletes the files: unticked until ticked, its label after it. */
const deleteFilesBox = (h: H, label: string, hint: string | null, checked: boolean) => {
  const id = h.id("delete-files");
  const hintId = h.id("delete-files-hint");
  return h.div
    .key("delete-files")
    .class("mt-4 space-y-1")
    .children(
      h.div.class("flex items-start gap-2.5").children(
        h.input
          .class("mt-0.5 size-4 shrink-0")
          .attrs({
            id,
            type: "checkbox",
            "aria-describedby": hint === null ? undefined : hintId,
          })
          .checked(checked)
          .on("change", ({ checked }) => DownloadsMessage.ToggledDeleteFiles({ checked })),
        h.label.class("text-sm font-medium").attr("for", id).children(label),
      ),
      hint === null ? null : h.p.class(`pl-6.5 ${HINT}`).attr("id", hintId).children(hint),
    );
};

/** The dialog; it stays in the page, closed, while nothing waits for a yes. */
export const removeDialog = (h: H, removal: Removal | null) => {
  const words = removal === null ? null : removalWords(removal);
  return confirmDialog(h, {
    titleId: h.id("remove-title"),
    title: words?.title ?? "Remove this download?",
    open: removal !== null,
    confirm: {
      label: words?.confirm ?? "Remove download",
      icon: "remove",
      onClick: DownloadsMessage.ConfirmedRemove(),
    },
    keep: words?.keep ?? "Keep download",
    onClose: DownloadsMessage.ClosedRemoveDialog(),
    body: [
      h.p
        .key("text")
        .class("mt-2 text-sm break-words")
        .attr("data-removal", "")
        .children(words?.text ?? null),
      words?.many === true && removal !== null
        ? h.ul
            .key("names")
            .class(
              "mt-3 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm text-slate-600 dark:text-slate-300",
            )
            .attr("aria-label", "Downloads to remove")
            .children(
              removal.names.map((name, index) =>
                h.li.key(`${index}`).class("break-all").children(name),
              ),
            )
        : null,
      words?.deleteFiles === null || words === null || removal === null
        ? null
        : deleteFilesBox(h, words.deleteFiles, words.deleteHint, removal.deleteFiles),
    ],
  });
};
