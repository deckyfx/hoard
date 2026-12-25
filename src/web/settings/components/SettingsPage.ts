import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { icon } from "../../../ui/icons.ts";
import { CARD, FOCUS, HINT } from "../../../ui/tokens.ts";
import { ListKeys } from "../../keys/queries/ListKeys.ts";
import { KeysApi } from "../../keys/services/KeysApi.ts";
import { AppRoute } from "../../routes.ts";
import { settingsSections } from "../../shell/Nav.ts";
import { panel, topBar, viewHeader } from "../../shell/Panel.ts";
import { SettingsEvents } from "./model.ts";

/** Facts the Settings page reacts to. */
const SettingsPageMessage = UiSchema.TaggedEnum({ ClickedOpenNavigation: {} });

/**
 * The list of settings pages, without its Layers, for tests. It is what
 * Settings opens on a phone, where the sidebar with the same menu is a drawer.
 */
export const SettingsPageNoDeps = Html.component({
  name: "Settings",
  model: Schema.Struct({}),
  message: SettingsPageMessage,
  events: SettingsEvents,
  queries: { keys: { query: ListKeys, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: {
    ClickedOpenNavigation: ($) => $.emit(SettingsEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Settings")],
  view: (h) => {
    const keys = Option.getOrNull(
      Option.map(AsyncResult.value(h.queries.keys), (all) => all.length),
    );
    return panel(
      h,
      topBar(h, SettingsPageMessage.ClickedOpenNavigation()),
      viewHeader(h, "Settings", "How Hoard downloads, and who may use it."),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Settings", tabindex: "0" })
        .children(
          h.div.class("settings-grid").children(
            settingsSections(AppRoute.Settings(), { keys }).map((section) => {
              const headingId = h.id("section", section.key);
              return h.section
                .key(section.key)
                .attr("aria-labelledby", headingId)
                .children(
                  h.h2
                    .class("mb-2 text-sm font-semibold text-slate-600 dark:text-slate-400")
                    .attr("id", headingId)
                    .children(section.heading),
                  h.ul
                    .class(
                      `${CARD} divide-y divide-slate-200 overflow-hidden dark:divide-slate-800`,
                    )
                    .children(
                      section.items.map((item) =>
                        h.li.key(item.key).children(
                          h.a
                            .class(
                              `flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-slate-900/4 dark:hover:bg-white/5 ${FOCUS} focus-visible:-outline-offset-2`,
                            )
                            .attr("href", item.href)
                            .children(
                              h.span
                                .class("text-slate-500 dark:text-slate-400")
                                .children(icon(h, item.icon, { size: "size-5" })),
                              h.span.class("min-w-0 flex-1").children(
                                h.span.class("block text-sm font-medium").children(item.label),
                                // A space, so the link's name reads as two parts.
                                " ",
                                h.span.class(`block ${HINT}`).children(item.hint),
                              ),
                              h.span
                                .class("text-slate-400 rtl:rotate-180")
                                .children(icon(h, "details", { size: "size-4" })),
                            ),
                        ),
                      ),
                    ),
                );
            }),
          ),
        ),
    );
  },
});

/** The Settings page with its Layers. The root provides the Eden client. */
export const SettingsPage = SettingsPageNoDeps.pipe(
  Component.provide(ListKeys.layer.pipe(Layer.provide(KeysApi.layer))),
);
