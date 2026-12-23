/**
 * An on/off switch for a setting that takes effect as a choice, not an action:
 * a native checkbox with `role="switch"`, so it keeps the checkbox's keyboard
 * (Space), form value and `checked` state, and is announced as a switch, "on"
 * or "off". Chrome has no `switch` attribute yet, so the track and thumb are
 * drawn here; the attribute is set as well for browsers that draw their own.
 */
import type { Html } from "effect/ui/html";

/** What {@link toggleSwitch} draws. */
export interface SwitchOptions<M> {
  /** The input's id: a `<label for>` elsewhere names the switch. */
  readonly id: string;
  readonly checked: boolean;
  /** Sent on every change; read the new state from the Model, as it is the opposite of `checked`. */
  readonly onChange: M;
  readonly disabled?: boolean;
  /** Ids of the text that explains the switch. */
  readonly describedBy?: string;
  /** The name it is sent under in a form. */
  readonly name?: string;
}

/**
 * The track: grey when off, the brand's green when on, with a focus ring of its
 * own. In light mode the grey is slate-500, about 4.7:1 against the white card
 * and thumb, above the 3:1 that WCAG 1.4.11 asks of a control's boundary.
 */
const TRACK =
  "peer relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-slate-500 transition-colors duration-150 checked:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:bg-slate-600 dark:checked:bg-emerald-500 dark:focus-visible:outline-emerald-400 forced-colors:appearance-auto";

/** The thumb, which slides right when the switch is on. */
const THUMB =
  "pointer-events-none absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow-sm ring-1 ring-slate-900/10 transition-transform duration-150 peer-checked:translate-x-5 motion-reduce:transition-none forced-colors:hidden";

/** A switch. The root is a wrapper that keeps the thumb on its track. */
export const toggleSwitch = <M>(h: Html.H<M>, options: SwitchOptions<M>) =>
  h.span.class("relative inline-flex shrink-0").children(
    h.input
      .class(TRACK)
      .attrs({
        id: options.id,
        type: "checkbox",
        role: "switch",
        switch: "",
        name: options.name,
        "aria-describedby": options.describedBy,
      })
      .disabled(options.disabled ?? false)
      .checked(options.checked)
      .on("change", options.onChange),
    h.span.class(THUMB).attr("aria-hidden", "true"),
  );
