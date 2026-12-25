/**
 * The fields of the capture rules, for the dashboard's Browser capture page
 * and the extension's settings alike. The caller makes a `@container` of what
 * holds them: wide, the lists sit side by side.
 */
import type { Html } from "effect/ui/html";

import type { CaptureProblem } from "../domain/Capture.ts";
import type { CaptureDraft, CaptureField } from "./captureDraft.ts";
import { field } from "./form.ts";
import { HINT, INPUT } from "./tokens.ts";

/** What {@link captureFields} draws, and what it says as it is typed in. */
export interface CaptureFieldsOptions<M> {
  readonly draft: CaptureDraft;
  readonly problem: CaptureProblem | null;
  /** While they are being saved. */
  readonly disabled: boolean;
  readonly onInput: (field: CaptureField, value: string) => M;
  readonly onBlur: (field: CaptureField) => M;
}

/** The lists, with how much room each takes at first. */
const LISTS = [
  {
    name: "fileTypes",
    label: "File types to capture",
    hint: "Extensions, apart by spaces. ? stands for any one character.",
    rows: "6",
    wide: true,
  },
  {
    name: "mimeTypes",
    label: "MIME types to capture",
    hint: "For downloads whose name does not say what they are. One per line.",
    rows: "8",
    wide: false,
  },
  {
    name: "neverSites",
    label: "Never capture on these sites",
    hint: "One per line. example.com includes everything under it; *.example.com only what is under it.",
    rows: "8",
    wide: false,
  },
  {
    name: "pageSites",
    label: "Sites looked up for their videos",
    hint: "Here the Download button on a video offers the page's qualities and subtitles. One per line.",
    rows: "8",
    wide: true,
  },
] as const satisfies ReadonlyArray<{
  readonly name: CaptureField;
  readonly label: string;
  readonly hint: string;
  readonly rows: string;
  readonly wide: boolean;
}>;

/** The fields, in a fieldset of their own. */
export const captureFields = <M>(h: Html.H<M>, options: CaptureFieldsOptions<M>) => {
  const { draft, problem, disabled, onInput, onBlur } = options;
  const errorOf = (name: CaptureField) => (problem?.field === name ? `${problem.reason}.` : null);
  const minimum = field(h, {
    name: "minimumKB",
    label: "Minimum size (KB)",
    hint: "Smaller files stay in the browser. 0 for no minimum; a file of unknown size is captured.",
    hintClass: `text-xs ${HINT}`,
    error: errorOf("minimumKB"),
    className: "min-w-0 space-y-1.5 @3xl:col-span-2",
    control: (wiring) =>
      h.input
        .class(`${INPUT} max-w-40 tabular-nums`)
        .attrs({ ...wiring, name: "minimumKB", type: "text", inputmode: "numeric" })
        .value(draft.minimumKB)
        .on("input", ({ value }) => onInput("minimumKB", value))
        .on("blur", onBlur("minimumKB")),
  });
  const list = ({ name, label, hint, rows, wide }: (typeof LISTS)[number]) =>
    field(h, {
      name,
      label,
      hint,
      hintClass: `text-xs ${HINT}`,
      error: errorOf(name),
      className: `min-w-0 space-y-1.5 ${wide ? "@3xl:col-span-2" : ""}`,
      control: (wiring) =>
        h.textarea
          .class(`${INPUT} resize-y font-mono text-sm leading-relaxed`)
          .attrs({
            ...wiring,
            name,
            rows,
            spellcheck: "false",
            autocapitalize: "none",
            autocomplete: "off",
          })
          .value(draft[name])
          .on("input", ({ value }) => onInput(name, value))
          .on("blur", onBlur(name)),
    });
  const [types, mimes, never, pages] = LISTS;
  return h.fieldset
    .class("grid min-w-0 gap-5 disabled:opacity-60 @3xl:grid-cols-2")
    .attr("disabled", disabled ? "" : undefined)
    .children(list(types), list(mimes), list(never), minimum, list(pages));
};
