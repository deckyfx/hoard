import { Layer, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import type { ServerSettings, SettingsChange } from "../../../domain/Settings.ts";
import { Notice } from "../../../ui/Notice.ts";
import { plural } from "../../downloads/list.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, topBar, viewHeader } from "../../shell/Panel.ts";
import { ApplySettings, SaveSettings } from "../commands.ts";
import { GetSettings } from "../queries/GetSettings.ts";
import { SettingsApi } from "../services/SettingsApi.ts";
import { formatLimit, limitError, parseLimit, splitLimit } from "../speedLimit.ts";
import { AmountRef, limitForm } from "../views/LimitForm.ts";
import { SettingsEvents, SettingsMessage, SettingsModel, SettingsNotice } from "./model.ts";

export { SettingsEvents, SettingsMessage } from "./model.ts";

/** The form as the server's settings fill it: a limit's number and unit, or Off with 1 MiB/s ready. */
const formOf = ({ downloadSpeedLimit }: ServerSettings) =>
  downloadSpeedLimit === null
    ? ({ mode: "off", amount: "1", unit: "MiB" } as const)
    : ({ mode: "limit", ...splitLimit(downloadSpeedLimit) } as const);

/** What a save says it did. */
const savedText = ({ downloadSpeedLimit }: ServerSettings): string =>
  downloadSpeedLimit === null
    ? "Saved: Off. Downloads take the saved limit as they start or resume."
    : `Saved: ${formatLimit(downloadSpeedLimit)} per download. Downloads take the saved limit as they start or resume.`;

/** What applying says it did: the server counts the downloads it stopped and rescheduled. */
const appliedText = (restarted: number): string =>
  restarted === 0
    ? "No running download was rescheduled."
    : `Rescheduled ${plural(restarted, "running download")}. Each takes the saved limit as it starts again.`;

/** Focuses the number after a submit it failed. */
const focusAmount = HtmlCommand.focus(AmountRef, () => SettingsMessage.FocusedAmount());

/**
 * What Back and forward bring back: what is typed, and nothing said for a
 * moment. An untouched form follows the server's limit again as it loads. A
 * save still running keeps its sent draft, so its reply can settle the form.
 */
export const restoreSettings = (model: SettingsModel): SettingsModel => ({
  ...model,
  notice: SettingsNotice.Idle(),
});

/** The Speed limit page, without its Layers, for tests. */
export const SpeedLimitNoDeps = Html.component({
  name: "SpeedLimit",
  model: SettingsModel,
  message: SettingsMessage,
  events: SettingsEvents,
  queries: {
    settings: {
      query: GetSettings,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? SettingsMessage.LoadedSettings({ settings: result.value })
          : Option.exists(AsyncResult.error(result), isSignedOut)
            ? SettingsMessage.LostSession()
            : undefined,
    },
  },
  restore: restoreSettings,
}).make({
  init: () => ({
    mode: "off",
    amount: "1",
    unit: "MiB",
    error: null,
    edited: false,
    submitted: null,
    notice: SettingsNotice.Idle(),
  }),
  update: {
    // Each result refreshes an untouched form, as when the speed card changed the limit; an
    // edited one, even one typed in before the first result came, stays as it is.
    LoadedSettings: ($, { settings }) =>
      $.model.edited ? $.model : $.evolve({ ...formOf(settings), error: null }),
    ChoseMode: ($, { mode }) =>
      $.evolve({ mode, edited: true, error: (error) => (mode === "off" ? null : error) }),
    // Typing only clears an error, once the number is right; leaving the field says what is wrong.
    ChangedAmount: ($, { value }) =>
      $.evolve({
        mode: "limit",
        amount: value,
        edited: true,
        error: (error) =>
          error !== null && limitError(value, $.model.unit) === null ? null : error,
      }),
    LeftAmount: ($) => {
      if ($.model.mode === "off" || $.model.amount.trim() === "") return $.model;
      return $.evolve({ error: limitError($.model.amount, $.model.unit) });
    },
    FocusedAmount: ($) => $.model,
    ChoseUnit: ($, { unit }) =>
      $.evolve({
        unit,
        edited: true,
        error: (error) => (error === null ? null : limitError($.model.amount, unit)),
      }),
    ChosePreset: ($, { bytes }) =>
      $.evolve({ mode: "limit", ...splitLimit(bytes), edited: true, error: null }),
    SubmittedSettings: ($) => {
      // Not before the saved limit is known: the form's Off would overwrite one nobody saw. A
      // limit read once stays known, even when a later refetch fails.
      if (Option.isNone(AsyncResult.value($.queries.settings))) return $.model;
      const parsed =
        $.model.mode === "off"
          ? ({ ok: true, bytes: null } as const)
          : parseLimit($.model.amount, $.model.unit);
      if (!parsed.ok) return $.evolve({ error: parsed.error }).run(focusAmount);
      const settings: SettingsChange = { downloadSpeedLimit: parsed.bytes };
      // Kept as edited while the save runs, so no refetch replaces the draft before the server
      // has taken it; what was sent is kept to compare with when the save succeeds.
      const { mode, amount, unit } = $.model;
      return $.evolve({
        error: null,
        edited: true,
        submitted: () => ({ mode, amount, unit }),
        notice: () => SettingsNotice.Idle(),
      }).run(
        SaveSettings.make({ settings }).pipe(
          Command.match({
            onSuccess: (saved) => SettingsMessage.SucceededSaveSettings({ settings: saved }),
            onFailure: ({ status, reason }) =>
              SettingsMessage.FailedSaveSettings({ status, reason }),
          }),
        ),
      );
    },
    // The controls are disabled while the save runs. The form takes the saved limit only if it
    // is still what was sent; an edit that came in meanwhile is kept, still unsaved.
    SucceededSaveSettings: ($, { settings }) => {
      const notice = () => SettingsNotice.Done({ text: savedText(settings) });
      const sent = $.model.submitted;
      const unchanged =
        sent !== null &&
        sent.mode === $.model.mode &&
        sent.amount === $.model.amount &&
        sent.unit === $.model.unit;
      return unchanged
        ? $.evolve({ ...formOf(settings), edited: false, submitted: null, notice })
        : $.evolve({ submitted: null, notice });
    },
    FailedSaveSettings: ($, { status, reason }) =>
      status === 401
        ? $.emit(SettingsEvents.LostSession())
        : // Not saved: the form still holds the person's choice, which a refetch must not replace.
          $.evolve({
            edited: true,
            submitted: null,
            notice: () => SettingsNotice.Refused({ reason }),
          }),
    ClickedApply: ($) =>
      $.evolve({ notice: () => SettingsNotice.Idle() }).run(
        ApplySettings.make().pipe(
          Command.match({
            onSuccess: (applied) => SettingsMessage.SucceededApplySettings({ applied }),
            onFailure: ({ status, reason }) =>
              SettingsMessage.FailedApplySettings({ status, reason }),
          }),
        ),
      ),
    SucceededApplySettings: ($, { applied }) =>
      $.evolve({ notice: () => SettingsNotice.Done({ text: appliedText(applied.restarted) }) }),
    FailedApplySettings: ($, { status, reason }) =>
      status === 401
        ? $.emit(SettingsEvents.LostSession())
        : $.evolve({ notice: () => SettingsNotice.Refused({ reason }) }),
    LostSession: ($) => $.emit(SettingsEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(SettingsEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Speed limit")],
  view: (h, model) => {
    const saved = Option.match(AsyncResult.value(h.queries.settings), {
      onNone: () => undefined,
      onSome: (settings) => settings.downloadSpeedLimit,
    });
    return panel(
      h,
      topBar(h, SettingsMessage.ClickedOpenNavigation()),
      viewHeader(
        h,
        "Speed limit",
        saved === undefined ? "Loading…" : `Each download: ${formatLimit(saved)}`,
      ),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Speed limit", tabindex: "0" })
        .children(
          h.div.class("settings-grid").children(
            AsyncResult.isFailure(h.queries.settings) && saved === undefined
              ? Notice(h, "danger", { announce: true }).children(
                  Option.match(AsyncResult.error(h.queries.settings), {
                    onNone: () => "Can't read the settings.",
                    onSome: ({ reason }) => reason,
                  }),
                )
              : limitForm(h, model, {
                  saved,
                  saving: h.isRunning(SaveSettings),
                  applying: h.isRunning(ApplySettings),
                }),
          ),
        ),
    );
  },
});

/** The Speed limit page with its Layers. The root provides the Eden client. */
export const SpeedLimit = SpeedLimitNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSettings.layer, SaveSettings.layer, ApplySettings.layer).pipe(
      Layer.provide(SettingsApi.layer),
    ),
  ),
);
