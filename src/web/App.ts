import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GetHealth } from "./health/queries/GetHealth.ts";
import { HealthApi } from "./health/services/HealthApi.ts";

/** Facts the root component reacts to. None yet. */
export const AppMessage = UiSchema.TaggedEnum({});

/** Root component without its Layers, for tests. */
export const AppNoDeps = Html.component({
  name: "App",
  model: Schema.Struct({}),
  message: AppMessage,
  queries: {
    health: { query: GetHealth, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.main.class("w-full p-6").children(
      h.h1.class("text-3xl font-bold").children("Hoard"),
      AsyncResult.match(h.queries.health, {
        onInitial: () => h.p.class("mt-4 text-slate-500").children("Connecting…"),
        onFailure: () =>
          h.p
            .class("mt-4 text-red-600")
            .attr("role", "alert")
            .children("Can't reach the server."),
        onSuccess: () =>
          h.p
            .class("mt-4 text-emerald-600")
            .attr("role", "status")
            .children("Server is up."),
      }),
    ),
});

/** Root component. Entry modules still provide the API client. */
export const App = AppNoDeps.pipe(
  Component.provide(GetHealth.layer.pipe(Layer.provide(HealthApi.layer))),
);
