/** The capture rules this browser applies: changed here, or copied from the server's. */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { CaptureRules } from "../../../domain/Capture.ts";
import {
  CaptureDraft,
  captureDraftOf,
  captureDraftProblem,
  CaptureField,
  captureRulesOf,
} from "../../../ui/captureDraft.ts";
import { captureFields } from "../../../ui/CaptureFields.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { RulesStore, SettingsStore } from "../../shared/Browser.ts";
import { GetRules } from "../../shared/features.ts";
import { HoardClient, request } from "../../shared/HoardClient.ts";
import { waiting } from "../../shared/parts.ts";
import { permissionTurn } from "../turn.ts";
import { settingsCard } from "../views/rows.ts";

/** Facts the card reacts to. */
export const RulesMessage = UiSchema.TaggedEnum({
  ChangedField: { name: CaptureField, value: Schema.String },
  LeftField: { name: CaptureField },
  SubmittedRules: {},
  ClickedSync: {},
  SucceededRules: { text: Schema.String },
  FailedRules: { reason: Schema.String },
});

/** Keeps the rules in this browser. */
export class SaveRules extends Command.Service<SaveRules>()("extension/SaveRules", {
  args: { rules: CaptureRules },
  success: RulesMessage,
  invalidates: () => [GetRules],
}) {
  /** Runs over {@link RulesStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* RulesStore;
      return ({ rules }) =>
        store.save(rules).pipe(
          permissionTurn.withPermit,
          Effect.match({
            onSuccess: () => RulesMessage.SucceededRules({ text: "Saved in this browser." }),
            onFailure: ({ reason }) => RulesMessage.FailedRules({ reason: `Not saved: ${reason}` }),
          }),
        );
    }),
  );
}

/** Copies the server's rules over this browser's. */
export class SyncRules extends Command.Service<SyncRules>()("extension/SyncRules", {
  success: RulesMessage,
  invalidates: () => [GetRules],
}) {
  /** Runs over the saved server and {@link RulesStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* RulesStore;
      const settings = yield* SettingsStore;
      const clients = yield* HoardClient;
      return () =>
        Effect.gen(function* () {
          const saved = Option.getOrNull(yield* settings.load);
          if (saved === null) {
            return RulesMessage.FailedRules({
              reason: "Not synced: save the server address and API key first.",
            });
          }
          const client = clients.connect(saved);
          const rules = yield* request(() => client.api.capture.get());
          // In turn with a reset, which may have forgotten the server meanwhile.
          return yield* Effect.gen(function* () {
            if (Option.isNone(yield* settings.load)) {
              return RulesMessage.FailedRules({ reason: "Not synced: the settings were reset." });
            }
            yield* store.save(rules);
            return RulesMessage.SucceededRules({ text: "Copied from Hoard, and saved." });
          }).pipe(permissionTurn.withPermit);
        }).pipe(
          Effect.catch(({ reason }) =>
            Effect.succeed(RulesMessage.FailedRules({ reason: `Not synced: ${reason}` })),
          ),
        );
    }),
  );
}

/** Root of the form, to focus its first wrong field. */
const RulesForm = Html.ref("RulesForm", "form");

/** The card, without its Layers, for tests. */
export const RulesCardNoDeps = Html.component({
  name: "RulesCard",
  props: Schema.Struct({}),
  model: Schema.Struct({
    /** What is typed; `null` while the form shows the rules in use. */
    draft: Schema.NullOr(CaptureDraft),
    problem: Schema.NullOr(Schema.Struct({ field: CaptureField, reason: Schema.String })),
    notice: Schema.NullOr(Schema.Struct({ ok: Schema.Boolean, text: Schema.String })),
  }),
  message: RulesMessage,
  queries: { rules: { query: GetRules, args: () => ({}) } },
}).make({
  init: () => ({ draft: null, problem: null, notice: null }),
  update: {
    ChangedField: ($, { name, value }) => {
      const kept = Option.map(AsyncResult.value($.queries.rules), captureDraftOf);
      const draft = $.model.draft ?? Option.getOrNull(kept);
      return draft === null
        ? $.model
        : $.evolve({
            draft: () => ({ ...draft, [name]: value }),
            problem: (problem) => (problem?.field === name ? null : problem),
            notice: () => null,
          });
    },
    LeftField: ($, { name }) => {
      if ($.model.draft === null || $.model.problem !== null) return $.model;
      const found = captureDraftProblem($.model.draft);
      return found?.field === name ? $.evolve({ problem: () => found }) : $.model;
    },
    SubmittedRules: ($) => {
      const { draft } = $.model;
      if (draft === null) {
        return $.evolve({ notice: () => ({ ok: true, text: "Saved in this browser." }) });
      }
      const problem = captureDraftProblem(draft);
      return problem !== null
        ? $.evolve({ problem: () => problem }).run(FormFocusInvalid.make({ ref: RulesForm }))
        : $.evolve({ problem: () => null, notice: () => null }).run(
            SaveRules.make({ rules: captureRulesOf(draft) }),
          );
    },
    ClickedSync: ($) => $.evolve({ notice: () => null }).run(SyncRules.make()),
    SucceededRules: ($, { text }) =>
      $.evolve({ draft: () => null, problem: () => null, notice: () => ({ ok: true, text }) }),
    FailedRules: ($, { reason }) => $.evolve({ notice: () => ({ ok: false, text: reason }) }),
  },
  view: (h, { draft, problem, notice }) => {
    const saving = h.isRunning(SaveRules);
    const syncing = h.isRunning(SyncRules);
    const kept = Option.getOrNull(Option.map(AsyncResult.value(h.queries.rules), captureDraftOf));
    const shown = draft ?? kept;
    return settingsCard(h, "What to capture", h.id("title")).children(
      shown === null
        ? AsyncResult.isFailure(h.queries.rules)
          ? Notice(h, "danger", { announce: true, className: "my-5" }).children(
              "Can't read the rules.",
            )
          : waiting(h, "Loading…")
        : h.form
            .class("@container space-y-5 py-5")
            .ref(RulesForm)
            .attrs({ novalidate: "", "aria-labelledby": h.id("title") })
            .on("submit", RulesMessage.SubmittedRules())
            .children(
              h.p
                .class(HINT)
                .children(
                  "Sync from Hoard replaces these with the ones in the dashboard, under Settings, Browser capture.",
                ),
              captureFields(h, {
                draft: shown,
                problem,
                disabled: saving || syncing,
                onInput: (name, value) => RulesMessage.ChangedField({ name, value }),
                onBlur: (name) => RulesMessage.LeftField({ name }),
              }),
              h.div.class("flex flex-wrap gap-2").children(
                button(h, {
                  kind: "icon-text",
                  tone: "primary",
                  type: "submit",
                  label: "Save rules",
                  busyLabel: "Saving…",
                  icon: "save",
                  busy: saving,
                  softDisabled: syncing,
                }),
                button(h, {
                  kind: "icon-text",
                  label: "Sync from Hoard",
                  busyLabel: "Syncing…",
                  icon: "refresh",
                  busy: syncing,
                  softDisabled: saving,
                  onClick: RulesMessage.ClickedSync(),
                }),
              ),
              liveRegion(h, "status")
                .attr("aria-label", "Capture rules")
                .children(
                  notice === null
                    ? null
                    : Notice(h, notice.ok ? "success" : "danger").children(notice.text),
                ),
            ),
    );
  },
});

/** The card. Entry modules provide the platform. */
export const RulesCard = RulesCardNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetRules.layer, SaveRules.layer, SyncRules.layer)),
);
