/** The question before an update, with the downloads that keep the old version. */
import { confirmDialog } from "../../../ui/Dialog.ts";
import { Notice } from "../../../ui/Notice.ts";
import { plural } from "../../downloads/list.ts";
import { type H, ToolsMessage, type ToolsModel } from "../components/model.ts";

/** What an update leaves running on the old version; `null` when nothing runs. */
export const keepsOldVersion = (running: number | null): string | null =>
  running === null
    ? "Hoard can't tell right now whether downloads are running. Those that are keep the old version until they restart."
    : running > 0
      ? `${plural(running, "running download")} ${running === 1 ? "keeps" : "keep"} the old version until ${running === 1 ? "it restarts" : "they restart"}.`
      : null;

/** The dialog; it stays in the page, closed, while no update waits for a yes. */
export const updateDialog = (
  h: H,
  confirming: ToolsModel["confirming"],
  name: string | null,
  /** `null` while the downloads are not known. */
  running: number | null,
) => {
  const warning = keepsOldVersion(running);
  const restartId = h.id("update-restart");
  return confirmDialog(h, {
    titleId: h.id("update-title"),
    title:
      confirming === null || name === null ? "Update?" : `Update ${name} to ${confirming.version}?`,
    open: confirming !== null,
    confirm: {
      label: "Update",
      icon: "download",
      tone: "primary",
      onClick: ToolsMessage.ConfirmedUpdate(),
    },
    keep: "Not now",
    onClose: ToolsMessage.ClosedUpdateDialog(),
    body: [
      h.p
        .key("text")
        .class("mt-2 text-sm")
        .children(
          "Hoard downloads it from GitHub, checks it against the release's SHA-256 and uses it for downloads that start from now on. The current copy stays until a later start.",
        ),
      warning === null
        ? null
        : Notice(h, "warning", { className: "mt-3" }).key("warning").children(warning),
      warning === null
        ? null
        : h.div
            .key("restart")
            .class("mt-3 flex items-center gap-2.5")
            .children(
              h.input
                .class("size-4 shrink-0 accent-emerald-700 dark:accent-emerald-500")
                .attrs({ id: restartId, type: "checkbox", name: "restart" })
                .checked(confirming?.restart ?? false)
                .on("change", ToolsMessage.ToggledRestart()),
              h.label
                .class("text-sm font-medium")
                .attr("for", restartId)
                .children("Restart running downloads after the update"),
            ),
    ],
  });
};
