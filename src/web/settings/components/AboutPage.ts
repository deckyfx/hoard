import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GetHealth } from "../../health/queries/GetHealth.ts";
import { HealthApi } from "../../health/services/HealthApi.ts";
import { panel, settingsLink, topBar, viewHeader } from "../../shell/Panel.ts";
import { aboutCard } from "../views/About.ts";
import { SettingsEvents } from "./model.ts";

/** Facts the About page reacts to. */
const AboutMessage = UiSchema.TaggedEnum({ ClickedOpenNavigation: {} });

/** The About page, without its Layers, for tests: which Hoard this server runs. */
export const AboutPageNoDeps = Html.component({
  name: "About",
  model: Schema.Struct({}),
  message: AboutMessage,
  events: SettingsEvents,
  queries: { health: { query: GetHealth, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: {
    ClickedOpenNavigation: ($) => $.emit(SettingsEvents.OpenedNavigation()),
  },
  head: () => [Head.title("About")],
  view: (h) => {
    const version = Option.getOrNull(
      Option.map(AsyncResult.value(h.queries.health), (health) => health.version),
    );
    return panel(
      h,
      topBar(h, AboutMessage.ClickedOpenNavigation(), settingsLink(h)),
      viewHeader(h, "About", "Which Hoard this server runs."),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "About", tabindex: "0" })
        .children(h.div.class("settings-grid").children(aboutCard(h, version))),
    );
  },
});

/** The About page with its Layers. The root provides the Eden client. */
export const AboutPage = AboutPageNoDeps.pipe(
  Component.provide(GetHealth.layer.pipe(Layer.provide(HealthApi.layer))),
);
