/** The questions before a plugin is installed or updated, and before it is removed. */
import { confirmDialog, dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { type H, PluginsMessage, type PluginsModel } from "../components/model.ts";
import { siteList, sourceLink } from "./parts.ts";

/** The install dialog; it stays in the page, closed, while no release waits for a yes. */
export const installDialog = (
  h: H,
  { offer, installing, offerError }: Pick<PluginsModel, "offer" | "installing" | "offerError">,
) => {
  const update = offer !== null && offer.installed !== null;
  return modalDialog(h, {
    titleId: h.id("install-title"),
    title:
      offer === null
        ? "Install?"
        : update
          ? `Change ${offer.name} from ${offer.installed} to ${offer.version}?`
          : `Install ${offer.name} ${offer.version}?`,
    open: offer !== null,
    onClose: PluginsMessage.ClosedInstallDialog(),
  }).children(
    offer === null
      ? null
      : h.div
          .key("offer")
          .class("mt-2 space-y-4")
          .children(
            offer.description === null ? null : h.p.class("text-sm").children(offer.description),
            h.p
              .class(HINT)
              .children(
                offer.latest ? "The newest release of " : "The release you chose of ",
                sourceLink(h, offer.source),
                ".",
              ),
            h.div.children(
              h.p.class("mb-1.5 text-sm font-medium").children("Used for downloads from"),
              siteList(h, offer.match, update ? offer.added : []),
            ),
            Notice(h, "warning").children(
              "A plugin is a program that runs on your server with Hoard's own rights, and it gets the cookies you send for these sites. Install only what you trust.",
            ),
          ),
    // Always in the dialog, so screen readers hear a refusal as it appears.
    liveRegion(h, "status").children(
      offerError === null ? null : Notice(h, "danger", { className: "mt-4" }).children(offerError),
    ),
    dialogActions(h).children(
      button(h, {
        kind: "text",
        label: "Cancel",
        autofocus: true,
        onClick: PluginsMessage.ClosedInstallDialog(),
      }),
      button(h, {
        kind: "icon-text",
        tone: "primary",
        key: "confirm-install",
        label: update ? "Update" : "Install plugin",
        busyLabel: update ? "Updating…" : "Installing…",
        icon: "download",
        busy: installing,
        onClick: PluginsMessage.ConfirmedInstall(),
      }),
    ),
  );
};

/** The remove dialog; closed while no plugin waits for a yes. */
export const removeDialog = (h: H, removing: PluginsModel["removing"]) =>
  confirmDialog(h, {
    titleId: h.id("remove-title"),
    title: removing === null ? "Remove?" : `Remove ${removing.name}?`,
    open: removing !== null,
    confirm: { label: "Remove", icon: "remove", onClick: PluginsMessage.ConfirmedRemove() },
    keep: "Keep it",
    onClose: PluginsMessage.ClosedRemoveDialog(),
    body: [
      h.p
        .class("mt-2 text-sm")
        .children(
          "Its files are deleted from the server. Unfinished downloads from its sites fail when they next start. You can install it again later.",
        ),
    ],
  });
