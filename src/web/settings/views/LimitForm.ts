/**
 * The speed limit form: Off, or a number and a unit with a few presets, then
 * Save, and Apply to running downloads now. One fieldset with a legend, radios
 * with their labels after them, and the number's error tied to it. While a
 * save runs the fieldset is disabled, so nothing typed then is lost when the
 * saved limit fills the form, and Apply waits for the save. Until the saved
 * limit is known the form is locked too: saving its Off before then would
 * overwrite a limit nobody had seen.
 */
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, ERROR, FOCUS, HINT, INPUT, LABEL } from "../../../ui/tokens.ts";
import {
  type H,
  SettingsMessage,
  type SettingsModel,
  SettingsNotice,
} from "../components/model.ts";
import { formatLimit, LIMIT_PRESETS, LIMIT_UNITS, parseLimit } from "../speedLimit.ts";

/** The number, so a failed submit can focus it. */
export const AmountRef = Html.ref("Amount", "input");

/** What the form draws besides its Model. */
export interface LimitFormState {
  /** The limit the server has now, once known. */
  readonly saved: number | null | undefined;
  readonly saving: boolean;
  readonly applying: boolean;
}

/** One radio and its label, after it. */
const radio = (
  h: H,
  mode: SettingsModel["mode"],
  label: string,
  checked: boolean,
  describedBy?: string,
) => {
  const id = h.id("mode", mode);
  return h.div
    .key(mode)
    .class("flex items-center gap-2.5")
    .children(
      h.input
        .class("size-4 shrink-0")
        .attrs({
          id,
          type: "radio",
          name: "limit-mode",
          value: mode,
          "aria-describedby": describedBy,
        })
        .checked(checked)
        .on("change", () => SettingsMessage.ChoseMode({ mode })),
      h.label.class("text-sm font-medium").attr("for", id).children(label),
    );
};

/** The preset buttons: each fills the form with its limit; pressed when it is the one typed. */
const presets = (h: H, model: SettingsModel) => {
  const typed = parseLimit(model.amount, model.unit);
  return h.div
    .class("flex flex-wrap gap-2")
    .attrs({ role: "group", "aria-label": "Presets" })
    .children(
      LIMIT_PRESETS.map((bytes) => {
        const pressed = model.mode === "limit" && typed.ok && typed.bytes === bytes;
        return h.button
          .key(String(bytes))
          .class(
            `min-h-9 rounded-full border px-3 text-sm font-medium tabular-nums pointer-coarse:min-h-11 ${FOCUS} ${
              pressed
                ? "border-emerald-600 bg-emerald-50 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-100"
                : "border-slate-300 text-slate-700 hover:bg-slate-900/5 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-white/6"
            }`,
          )
          .attrs({ type: "button", "aria-pressed": pressed ? "true" : "false" })
          .on("click", SettingsMessage.ChosePreset({ bytes }))
          .children(formatLimit(bytes));
      }),
    );
};

/** The number and its unit, with the error under them. */
const amountRow = (h: H, model: SettingsModel) => {
  const amountId = h.id("amount");
  const unitId = h.id("unit");
  const errorId = h.id("amount-error");
  return h.div.class("space-y-1.5").children(
    h.div.class("flex flex-wrap items-end gap-2").children(
      h.div.class("w-32 space-y-1.5").children(
        h.label.class(LABEL).attr("for", amountId).children("Speed"),
        h.input
          .ref(AmountRef)
          .class(`${INPUT} tabular-nums`)
          .attrs({
            id: amountId,
            name: "amount",
            type: "text",
            inputmode: "decimal",
            autocomplete: "off",
            enterkeyhint: "done",
            "aria-invalid": model.error === null ? undefined : "true",
            "aria-describedby": errorId,
          })
          .value(model.amount)
          .on("input", ({ value }) => SettingsMessage.ChangedAmount({ value }))
          .on("blur", SettingsMessage.LeftAmount()),
      ),
      h.div.class("space-y-1.5").children(
        h.label.class(LABEL).attr("for", unitId).children("Unit"),
        h.select
          .class(`${INPUT} w-auto pr-8`)
          .attrs({ id: unitId, name: "unit" })
          .value(model.unit)
          .on("change", ({ value }) =>
            SettingsMessage.ChoseUnit({ unit: value === "MiB" ? "MiB" : "KiB" }),
          )
          .children(
            LIMIT_UNITS.map((unit) => h.option.key(unit).attr("value", unit).children(`${unit}/s`)),
          ),
      ),
    ),
    h.p.class(ERROR).attr("id", errorId).children(model.error),
  );
};

/** The card with the speed limit form. */
export const limitForm = (h: H, model: SettingsModel, state: LimitFormState) => {
  const headingId = h.id("downloads-heading");
  const hintId = h.id("limit-hint");
  const locked = state.saving || state.saved === undefined;
  return h.section
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("Downloads"),
      h.form
        .class("mt-4 space-y-5")
        .attrs({ novalidate: "", "aria-labelledby": headingId })
        .on("submit", SettingsMessage.SubmittedSettings())
        .children(
          h.fieldset
            .class("space-y-3 disabled:opacity-60")
            .attr("disabled", locked ? "" : undefined)
            .children(
              h.legend.class(LABEL).children("Download speed limit"),
              h.p
                .class(HINT)
                .attr("id", hintId)
                .children(
                  "Applies to each download on its own, as it starts or resumes. ",
                  `Now: ${state.saved === undefined ? "…" : formatLimit(state.saved)}${
                    state.saved === null || state.saved === undefined ? "" : " per download"
                  }.`,
                ),
              radio(h, "off", "Off", model.mode === "off", hintId),
              radio(h, "limit", "Limit each download to", model.mode === "limit", hintId),
              h.div.class("space-y-3 pl-6.5").children(amountRow(h, model), presets(h, model)),
            ),
          // Always in the page, so screen readers hear what appears in it.
          liveRegion(h, "status").children(
            SettingsNotice.match(model.notice, {
              Idle: () => null,
              Done: ({ text }) => Notice(h, "success").children(text),
              Refused: ({ reason }) => Notice(h, "danger").children(reason),
            }),
          ),
          h.div.class("flex flex-wrap gap-2").children(
            button(h, {
              kind: "icon-text",
              tone: "primary",
              type: "submit",
              label: "Save",
              busyLabel: "Saving…",
              icon: "save",
              busy: state.saving,
              disabled: state.saved === undefined,
            }),
            button(h, {
              kind: "icon-text",
              label: "Apply to running downloads now",
              busyLabel: "Restarting…",
              icon: "refresh",
              busy: state.applying,
              disabled: state.saving,
              onClick: SettingsMessage.ClickedApply(),
            }),
          ),
          h.p
            .class(`text-xs ${HINT}`)
            .children(
              "Applying restarts the running downloads; each takes the saved limit as it starts again. Most continue where they stopped; one from a server that can't resume starts over.",
            ),
        ),
    );
};
