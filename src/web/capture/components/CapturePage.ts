/** Settings → Browser capture: what extensions take over from the browser, once they sync. */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { ApiError } from "../../../domain/ApiError.ts";
import { CaptureRules } from "../../../domain/Capture.ts";
import {
  CaptureDraft,
  captureDraftOf,
  captureDraftProblem,
  CaptureField,
  captureRulesOf,
  DEFAULT_CAPTURE_DRAFT,
} from "../../../ui/captureDraft.ts";
import { captureFields } from "../../../ui/CaptureFields.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, settingsLink, topBar, viewHeader } from "../../shell/Panel.ts";
import { GetCaptureRules } from "../queries/GetCaptureRules.ts";
import { CaptureApi } from "../services/CaptureApi.ts";

/** Facts the page reacts to. */
export const CaptureMessage = UiSchema.TaggedEnum({
  ChangedField: { name: CaptureField, value: Schema.String },
  LeftField: { name: CaptureField },
  ClickedDefaults: {},
  SubmittedRules: {},
  SucceededSave: { rules: CaptureRules },
  FailedSave: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** What the page tells its parent. */
export const CaptureEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** Replaces the rules. */
export class SaveCaptureRules extends Command.Service<SaveCaptureRules>()("capture/Save", {
  args: { rules: CaptureRules },
  success: CaptureMessage,
  invalidates: () => [GetCaptureRules],
}) {
  /** Runs through {@link CaptureApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* CaptureApi;
      return ({ rules }) =>
        api.save(rules).pipe(
          Effect.match({
            onSuccess: (kept) => CaptureMessage.SucceededSave({ rules: kept }),
            onFailure: ({ status, reason }) => CaptureMessage.FailedSave({ status, reason }),
          }),
        );
    }),
  );
}

const Model = Schema.Struct({
  /** What is typed; `null` while the form shows what the server keeps. */
  draft: Schema.NullOr(CaptureDraft),
  /** What is wrong, once a field was left or the form was submitted. */
  problem: Schema.NullOr(Schema.Struct({ field: CaptureField, reason: Schema.String })),
  notice: Schema.NullOr(Schema.Struct({ ok: Schema.Boolean, text: Schema.String })),
});

const INITIAL: typeof Model.Type = { draft: null, problem: null, notice: null };

/** Root of the form, to focus its first wrong field. */
const RulesForm = Html.ref("CaptureRulesForm", "form");

const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut) ? CaptureMessage.LostSession() : undefined;

/** The page, without its Layers, for tests. */
export const CapturePageNoDeps = Html.component({
  name: "CapturePage",
  model: Model,
  message: CaptureMessage,
  events: CaptureEvents,
  queries: { rules: { query: GetCaptureRules, args: () => ({}), onChange: lostSession } },
  restore: () => INITIAL,
}).make({
  init: () => INITIAL,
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
    ClickedDefaults: ($) =>
      $.evolve({
        draft: () => DEFAULT_CAPTURE_DRAFT,
        problem: () => null,
        notice: () => ({ ok: true, text: "Defaults filled in. Save to keep them." }),
      }),
    SubmittedRules: ($) => {
      const { draft } = $.model;
      if (draft === null) return $.evolve({ notice: () => ({ ok: true, text: "Saved." }) });
      const problem = captureDraftProblem(draft);
      return problem !== null
        ? $.evolve({ problem: () => problem }).run(FormFocusInvalid.make({ ref: RulesForm }))
        : $.evolve({ problem: () => null, notice: () => null }).run(
            SaveCaptureRules.make({ rules: captureRulesOf(draft) }),
          );
    },
    SucceededSave: ($, { rules }) =>
      $.evolve({
        // As the server keeps them, even should reading them again fail.
        draft: () => captureDraftOf(rules),
        notice: () => ({
          ok: true,
          text: "Saved. Press Sync from Hoard in each browser's extension settings to use it there.",
        }),
      }),
    FailedSave: ($, { status, reason }) =>
      status === 401
        ? $.emit(CaptureEvents.LostSession())
        : $.evolve({ notice: () => ({ ok: false, text: `Not saved. ${reason}` }) }),
    LostSession: ($) => $.emit(CaptureEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(CaptureEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Browser capture")],
  view: (h, { draft, problem, notice }) => {
    const saving = h.isRunning(SaveCaptureRules);
    const kept = Option.getOrNull(Option.map(AsyncResult.value(h.queries.rules), captureDraftOf));
    const shown = draft ?? kept;
    return panel(
      h,
      topBar(h, CaptureMessage.ClickedOpenNavigation(), settingsLink(h)),
      viewHeader(h, "Browser capture", "Which downloads the browser extension takes over."),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Browser capture", tabindex: "0" })
        .children(
          h.div.class("settings-grid").children(
            shown === null
              ? AsyncResult.isFailure(h.queries.rules)
                ? Notice(h, "danger", { announce: true }).children(
                    Option.match(AsyncResult.error(h.queries.rules), {
                      onNone: () => "Can't read the rules.",
                      onSome: ({ reason }) => reason,
                    }),
                  )
                : waiting(h, "Loading…")
              : h.form
                  .class(`${CARD} @container space-y-5 p-5`)
                  .ref(RulesForm)
                  .attrs({ novalidate: "", "aria-label": "Browser capture" })
                  .on("submit", CaptureMessage.SubmittedRules())
                  .children(
                    h.p
                      .class(HINT)
                      .children(
                        "Extensions copy these with Sync from Hoard, in their settings. Capture itself is turned on there, for each browser.",
                      ),
                    captureFields(h, {
                      draft: shown,
                      problem,
                      disabled: saving,
                      onInput: (name, value) => CaptureMessage.ChangedField({ name, value }),
                      onBlur: (name) => CaptureMessage.LeftField({ name }),
                    }),
                    h.div.class("flex flex-wrap gap-2").children(
                      button(h, {
                        kind: "icon-text",
                        tone: "primary",
                        type: "submit",
                        label: "Save",
                        busyLabel: "Saving…",
                        icon: "save",
                        busy: saving,
                      }),
                      button(h, {
                        kind: "text",
                        label: "Fill in the defaults",
                        softDisabled: saving,
                        onClick: CaptureMessage.ClickedDefaults(),
                      }),
                    ),
                    liveRegion(h, "status").children(
                      notice === null
                        ? null
                        : Notice(h, notice.ok ? "success" : "danger").children(notice.text),
                    ),
                  ),
          ),
        ),
    );
  },
});

/** The page with its Layers. The root provides the Eden client. */
export const CapturePage = CapturePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetCaptureRules.layer, SaveCaptureRules.layer).pipe(
      Layer.provide(CaptureApi.layer),
    ),
  ),
);
