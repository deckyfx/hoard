import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { BrowserError, HostAccess, SettingsStore } from "../../shared/Browser.ts";
import { pageHeading, waiting } from "../../shared/parts.ts";
import { Notice } from "../../../ui/Notice.ts";
import { ALL_SITES } from "../../shared/url.ts";
import { OptionsFormNoDeps, SaveSettings, TestConnection } from "./OptionsForm.ts";

/** What the form starts from. */
const Saved = Schema.Struct({
  server: Schema.String,
  apiKey: Schema.Redacted(Schema.String),
  cookies: Schema.Boolean,
});

/** The saved settings, or blanks on first use. */
export class GetSaved extends Query.Service<GetSaved>()("extension/GetSaved", {
  args: {},
  success: Saved,
  error: BrowserError,
  // The form owns the values once it has them.
  staleTime: "Infinity",
}) {
  /** Reads settings and permissions. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* SettingsStore;
      const access = yield* HostAccess;
      return () =>
        Effect.gen(function* () {
          const saved = yield* store.load;
          return Option.isNone(saved)
            ? { server: "", apiKey: Redacted.make(""), cookies: false }
            : { ...saved.value, cookies: saved.value.cookies && (yield* access.has(ALL_SITES)) };
        });
    }),
  );
}

/** The form with the Layers of its Commands. */
const OptionsForm = OptionsFormNoDeps.pipe(
  Component.provide(Layer.mergeAll(SaveSettings.layer, TestConnection.layer)),
);

/** The options page, without its query Layer. */
export const OptionsPageNoDeps = Html.component({
  name: "OptionsPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    saved: { query: GetSaved, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.main.class("min-h-screen w-full").children(
      h.header
        .class(
          "border-b border-slate-300 bg-white px-6 py-4 dark:border-slate-700 dark:bg-slate-900",
        )
        .children(pageHeading(h, "Hoard settings")),
      h.div.class("w-full p-6").children(
        AsyncResult.match(h.queries.saved, {
          onInitial: () => waiting(h, "Loading…"),
          onFailure: () =>
            Notice(h, "danger", { announce: true, className: "mt-2" }).children(
              "Can't read the settings.",
            ),
          onSuccess: ({ value }) => OptionsForm(h, { props: value }),
        }),
      ),
    ),
});

/** The options page. Entry modules provide the platform. */
export const OptionsPage = OptionsPageNoDeps.pipe(Component.provide(GetSaved.layer));
