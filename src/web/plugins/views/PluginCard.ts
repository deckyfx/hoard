/** One card of the Plugins page: a plugin installed, what it is for, and what can be done with it. */
import type { View } from "effect/ui";

import type { InstalledPlugin } from "../../../domain/Plugin.ts";
import { button } from "../../../ui/IconButton.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { type H, type PluginAction, PluginsMessage } from "../components/model.ts";
import { siteList, sourceLink } from "./parts.ts";

/** One fact of the card: a term and its value. */
const fact = (h: H, term: string, value: View.Input<PluginsMessage, never>) =>
  h.div.children(
    h.dt.class("text-xs font-medium text-slate-500 dark:text-slate-400").children(term),
    h.dd.class("mt-0.5 text-sm").children(value),
  );

/** The card. `action` is what runs for this plugin, and `busy` whether anything does. */
export const pluginCard = (
  h: H,
  plugin: InstalledPlugin,
  { action, busy }: { readonly action: PluginAction | null; readonly busy: boolean },
) => {
  const { id, name, source, previousVersion } = plugin;
  const headingId = h.id("plugin", id);
  const switchId = h.id("plugin-on", id);
  return h.section
    .key(id)
    .class(`${CARD} h-fit p-5`)
    .attrs({ "aria-labelledby": headingId, "data-plugin": id })
    .children(
      h.div.class("flex items-start justify-between gap-4").children(
        h.div
          .class("min-w-0")
          .children(
            h.h2.class("text-base font-semibold break-words").attr("id", headingId).children(name),
            plugin.description === null
              ? null
              : h.p.class(`mt-1 ${HINT}`).children(plugin.description),
          ),
        h.div.class("flex shrink-0 items-center gap-2.5").children(
          h.label
            .class("text-sm font-medium")
            .attr("for", switchId)
            .children("Use", h.span.class("sr-only").children(` ${name}`)),
          toggleSwitch(h, {
            id: switchId,
            checked: plugin.enabled,
            disabled: busy,
            onChange: PluginsMessage.ToggledPlugin({ id, enabled: !plugin.enabled }),
          }),
        ),
      ),
      h.dl
        .class("mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4")
        .children(
          fact(
            h,
            "Version",
            h.span
              .class("font-mono tabular-nums")
              .attr("data-version", "")
              .children(plugin.version),
          ),
          fact(h, "From", source === null ? "Copied in by hand" : sourceLink(h, source)),
          fact(
            h,
            "Installed",
            plugin.installedAt === null
              ? "Unknown"
              : h.time
                  .attr("datetime", plugin.installedAt)
                  .children(plugin.installedAt.slice(0, 10)),
          ),
          fact(h, "Sites", siteList(h, plugin.match)),
        ),
      h.div.class("mt-4 flex flex-wrap items-center gap-2").children(
        source === null
          ? null
          : button(h, {
              kind: "icon-text",
              key: `check:${id}`,
              label: "Check for updates",
              busyLabel: "Checking…",
              icon: "refresh",
              busy: action === "read",
              disabled: busy,
              onClick: PluginsMessage.ClickedRead({ source }),
            }),
        previousVersion === null
          ? null
          : button(h, {
              kind: "text",
              key: `back:${id}`,
              label: action === "back" ? "Going back…" : `Go back to ${previousVersion}`,
              disabled: busy,
              onClick: PluginsMessage.ClickedGoBack({ id }),
            }),
        button(h, {
          kind: "icon",
          tone: "danger",
          key: `remove:${id}`,
          label: `Remove ${name}`,
          icon: "remove",
          busy: action === "remove",
          disabled: busy,
          className: "ml-auto",
          onClick: PluginsMessage.ClickedRemove({ id, name }),
        }),
      ),
    );
};
