import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, topBar, viewHeader } from "../../shell/Panel.ts";
import { ListTools } from "../queries/ListTools.ts";
import { ToolsApi } from "../services/ToolsApi.ts";
import { toolCard } from "../views/ToolCard.ts";

/** Facts the Tools page reacts to. */
export const ToolsMessage = UiSchema.TaggedEnum({
  /** The list was refused because the sign-in is gone. */
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** What the page tells its parent. */
export const ToolsEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** The Tools page, without its Layers, for tests: the programs Hoard runs and their versions. */
export const ToolsPageNoDeps = Html.component({
  name: "Tools",
  model: Schema.Struct({}),
  message: ToolsMessage,
  events: ToolsEvents,
  queries: {
    tools: {
      query: ListTools,
      args: () => ({}),
      onChange: (result) =>
        Option.exists(AsyncResult.error(result), isSignedOut)
          ? ToolsMessage.LostSession()
          : undefined,
    },
  },
}).make({
  init: () => ({}),
  update: {
    LostSession: ($) => $.emit(ToolsEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(ToolsEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Tools")],
  view: (h) => {
    const tools = AsyncResult.value(h.queries.tools);
    return panel(
      h,
      topBar(h, ToolsMessage.ClickedOpenNavigation()),
      viewHeader(h, "Tools", "The programs Hoard runs downloads with."),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Tools", tabindex: "0" })
        .children(
          Option.match(tools, {
            onNone: () =>
              AsyncResult.isFailure(h.queries.tools)
                ? h.div.class("p-4").children(
                    Notice(h, "danger", { announce: true }).children(
                      Option.match(AsyncResult.error(h.queries.tools), {
                        onNone: () => "Can't list the tools.",
                        onSome: ({ reason }) => reason,
                      }),
                    ),
                  )
                : h.div.class("px-5").children(waiting(h, "Loading tools…")),
            onSome: (list) =>
              h.div.class("settings-grid").children(list.map((tool) => toolCard(h, tool))),
          }),
        ),
    );
  },
});

/** The Tools page with its Layers. The root provides the Eden client. */
export const ToolsPage = ToolsPageNoDeps.pipe(
  Component.provide(ListTools.layer.pipe(Layer.provide(ToolsApi.layer))),
);
