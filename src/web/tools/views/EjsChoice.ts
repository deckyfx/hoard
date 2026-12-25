/**
 * The EJS choice, between QuickJS-NG's card and Deno's: which runtime yt-dlp
 * runs YouTube's challenge code in. One fieldset with a legend, radios with
 * their labels after them, and Save: a change is not saved until then. Deno
 * can be chosen only once it is installed and runs.
 */
import type { EjsEngine } from "../../../domain/Tools.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT, LABEL } from "../../../ui/tokens.ts";
import { EjsNotice, type H, ToolsMessage, type ToolsModel } from "../components/model.ts";

/** What the choice draws besides the Model. */
export interface EjsChoiceState {
  /** The saved runtime, once known. */
  readonly saved: EjsEngine | undefined;
  /** Whether Deno is installed and runs, so it may be chosen. */
  readonly denoReady: boolean;
  readonly saving: boolean;
  /** Why the saved runtime could not be read, or `null`. */
  readonly problem: string | null;
  readonly retrying: boolean;
}

/** One radio and its label, after it. */
const radio = (
  h: H,
  engine: EjsEngine,
  label: string,
  checked: boolean,
  disabled: boolean,
  describedBy: string | undefined,
) => {
  const id = h.id("ejs", engine);
  return h.div
    .key(engine)
    .class("flex items-center gap-2.5")
    .children(
      h.input
        .class(
          "size-4 shrink-0 accent-emerald-700 disabled:cursor-not-allowed dark:accent-emerald-500",
        )
        .attrs({
          id,
          type: "radio",
          name: "ejs-engine",
          value: engine,
          "aria-describedby": describedBy,
          disabled: disabled ? "" : undefined,
        })
        .checked(checked)
        .on("change", () => ToolsMessage.ChoseEjs({ engine })),
      h.label
        .class(`text-sm font-medium ${disabled ? "text-slate-500 dark:text-slate-400" : ""}`)
        .attr("for", id)
        .children(label),
    );
};

/** The card with the EJS choice. */
export const ejsChoice = (h: H, model: ToolsModel, state: EjsChoiceState) => {
  const headingId = h.id("ejs-heading");
  const hintId = h.id("ejs-hint");
  const denoHintId = h.id("ejs-deno-hint");
  const chosen = model.ejsDraft ?? state.saved;
  const locked = state.saving || state.saved === undefined;
  return h.section
    .key("ejs")
    .class(`${CARD} h-fit p-5`)
    .attrs({ "aria-labelledby": headingId, "data-ejs": "" })
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("EJS engine in use"),
      state.problem === null
        ? null
        : h.div.class("mt-4 space-y-3").children(
            Notice(h, "danger", { announce: true }).children(state.problem),
            button(h, {
              kind: "icon-text",
              label: "Try again",
              busyLabel: "Trying…",
              icon: "retry",
              busy: state.retrying,
              onClick: ToolsMessage.ClickedRetryEjs(),
            }),
          ),
      h.form
        .class("mt-4 space-y-4")
        .attrs({ novalidate: "", "aria-labelledby": headingId })
        .on("submit", ToolsMessage.SubmittedEjs())
        .children(
          h.fieldset
            .class("space-y-3 disabled:opacity-60")
            .attr("disabled", locked ? "" : undefined)
            .children(
              h.legend.class(LABEL).children("Run YouTube's challenge code in"),
              h.p
                .class(HINT)
                .attr("id", hintId)
                .children("Each download takes the saved choice as it starts."),
              radio(
                h,
                "quickjs",
                "QuickJS-NG, from the image",
                chosen === "quickjs",
                false,
                hintId,
              ),
              radio(
                h,
                "deno",
                "Deno, installed from this page",
                chosen === "deno",
                !state.denoReady,
                state.denoReady ? hintId : denoHintId,
              ),
              state.denoReady
                ? null
                : h.p
                    .class(`pl-6.5 ${HINT}`)
                    .attr("id", denoHintId)
                    .children("Install Deno below to choose it."),
            ),
          liveRegion(h, "status").children(
            EjsNotice.match(model.ejsNotice, {
              Idle: () => null,
              Done: ({ text }) => Notice(h, "success").children(text),
              Refused: ({ reason }) => Notice(h, "danger").children(reason),
            }),
          ),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Save",
            busyLabel: "Saving…",
            icon: "save",
            busy: state.saving,
            disabled: state.saved === undefined || chosen === state.saved,
          }),
        ),
    );
};
