import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { BrowserError, HostAccess, SettingsStore } from "../../shared/Browser.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { GetConnection, GetDashboard } from "../../shared/connection.ts";
import { brandMark, waiting } from "../../shared/parts.ts";
import { ALL_SITES } from "../../shared/url.ts";
import { versionsCard } from "../views/versions.ts";
import { CaptureCard } from "./CaptureCard.ts";
import { RulesCard } from "./RulesCard.ts";
import { OptionsFormNoDeps, ResetSettings, SaveSettings, TestConnection } from "./OptionsForm.ts";

/** The page's title, in the tab and as its heading. */
export const OPTIONS_TITLE = "Hoard Extension Settings";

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
  Component.provide(Layer.mergeAll(SaveSettings.layer, TestConnection.layer, ResetSettings.layer)),
);

/** Facts the page reacts to. */
export const PageMessage = UiSchema.TaggedEnum({
  ClickedOpenDashboard: {},
  ResetEverything: {},
});

/** The options page, without its query and Command Layers. */
export const OptionsPageNoDeps = Html.component({
  name: "OptionsPage",
  props: Schema.Struct({ extensionVersion: Schema.String }),
  model: Schema.Struct({ resets: Schema.Finite }),
  message: PageMessage,
  queries: {
    saved: { query: GetSaved, args: () => ({}) },
    connection: { query: GetConnection, args: () => ({}) },
    dashboard: { query: GetDashboard, args: () => ({}) },
  },
}).make({
  init: () => ({ resets: 0 }),
  update: {
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    ResetEverything: ($) => $.evolve({ resets: (resets) => resets + 1 }),
  },
  head: () => [Head.title(OPTIONS_TITLE)],
  view: (h, { resets }) => {
    // Asked again after a save, the query keeps its old answer, marked waiting:
    // that answer is about the server saved before, so it counts as unknown.
    const connection =
      AsyncResult.isSuccess(h.queries.connection) && !h.queries.connection.waiting
        ? h.queries.connection.value
        : null;
    // The saved server's dashboard, `undefined` while storage is read: unsaved
    // changes in the form don't move it, and it does not wait for the server.
    const dashboard =
      AsyncResult.isSuccess(h.queries.dashboard) && !h.queries.dashboard.waiting
        ? h.queries.dashboard.value
        : undefined;
    const hintId = h.id("dashboard-hint");
    // The page's tint is on `<body>` in the shell, so it covers the whole page however long.
    return h.main.class("w-full").children(
      h.div.class("w-full space-y-6 px-4 py-6 sm:px-8 sm:py-8 lg:px-12").children(
        h.header.class("flex flex-wrap items-center gap-x-5 gap-y-4").children(
          brandMark(h, "size-10 rounded-xl shadow-sm sm:size-12"),
          h.div
            .class("min-w-0 flex-1 basis-48")
            .children(
              h.h1
                .class("text-xl font-semibold tracking-tight text-balance sm:text-2xl")
                .children(OPTIONS_TITLE),
              h.p
                .class(`mt-1 ${HINT}`)
                .children(
                  "Connect this browser to your Hoard server, then right-click any link to download it there.",
                ),
            ),
          h.div.class("flex flex-col items-end gap-1").children(
            button(h, {
              kind: "text",
              label: "Open Dashboard",
              // Still focusable without a server, so the hint that says why is read with it.
              softDisabled: typeof dashboard !== "string",
              attrs: { "aria-describedby": dashboard === null ? hintId : undefined },
              onClick: PageMessage.ClickedOpenDashboard(),
            }),
            dashboard === null
              ? h.p
                  .class("text-xs text-slate-500 dark:text-slate-400")
                  .attr("id", hintId)
                  .children("Save a server address first")
              : null,
          ),
        ),
        AsyncResult.match(h.queries.saved, {
          onInitial: () => waiting(h, "Loading…"),
          onFailure: () =>
            Notice(h, "danger", { announce: true }).children("Can't read the settings."),
          onSuccess: ({ value }) =>
            OptionsForm(h, {
              props: value,
              onEmit: { Reset: () => PageMessage.ResetEverything() },
            }),
        }),
        CaptureCard(h, { props: {} }),
        // A new one after a reset: it drops what was typed, and a sync still under way.
        RulesCard(h, { key: `rules-${resets}`, props: {} }),
        versionsCard(h, h.id("about"), h.props.extensionVersion, connection),
      ),
    );
  },
});

/** The options page. Entry modules provide the platform. */
export const OptionsPage = OptionsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSaved.layer, GetConnection.layer, GetDashboard.layer, OpenDashboard.layer),
  ),
);
