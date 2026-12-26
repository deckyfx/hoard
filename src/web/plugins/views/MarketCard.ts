/** One card of the Plugin market: a curated plugin, and whether it is installed. */
import type { MarketPlugin } from "../../../domain/Plugin.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { type H, PluginsMessage } from "../components/model.ts";
import { sourceLink } from "./parts.ts";

/** What a card says besides its plugin. */
export interface MarketCardState {
  /** The version installed; `null` when it is not. */
  readonly installed: string | null;
  /** Its release is being read. */
  readonly reading: boolean;
  readonly busy: boolean;
}

/** The card. */
export const marketCard = (h: H, plugin: MarketPlugin, state: MarketCardState) => {
  const headingId = h.id("market", plugin.id);
  return h.section
    .key(plugin.id)
    .class(`${CARD} flex h-full flex-col p-5`)
    .attrs({ "aria-labelledby": headingId, "data-market": plugin.id })
    .children(
      h.h2.class("text-base font-semibold break-words").attr("id", headingId).children(plugin.name),
      h.p.class(`mt-1 ${HINT}`).children(plugin.description),
      h.p.class("mt-3 mb-4 text-sm").children(sourceLink(h, plugin.source)),
      h.div.class("mt-auto flex min-h-10 items-center").children(
        state.installed === null
          ? button(h, {
              kind: "icon-text",
              tone: "primary",
              key: `install:${plugin.id}`,
              label: "Install",
              busyLabel: "Reading…",
              icon: "download",
              busy: state.reading,
              disabled: state.busy,
              onClick: PluginsMessage.ClickedRead({ source: plugin.source }),
              attrs: { "aria-describedby": headingId, "aria-haspopup": "dialog" },
            })
          : h.p
              .class(
                "inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400",
              )
              .children(
                icon(h, "done", { size: "size-4.5" }),
                "Installed",
                h.span
                  .class("font-mono font-normal text-slate-600 dark:text-slate-400")
                  .children(` ${state.installed}`),
              ),
      ),
    );
};
