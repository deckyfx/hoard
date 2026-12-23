/**
 * One labelled form field for every page: the label, the control, a hint and
 * an error, wired together. The control gets its `id`, `aria-invalid` and
 * `aria-describedby` from {@link field}, so a label always names it and a
 * screen reader reads its hint and error with it.
 */
import type { Validation, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { ERROR, HINT, LABEL } from "./tokens.ts";

/** The attributes that tie a control to its label, hint and error. Spread them into its `attrs`. */
export interface FieldWiring {
  readonly id: string;
  readonly "aria-invalid": "true" | undefined;
  readonly "aria-describedby": string | undefined;
}

/** What {@link field} draws. */
export interface FieldOptions<C> {
  /**
   * Names the field's ids in its component (`h.id(name)`, `h.id(name + "-hint")`,
   * `h.id(name + "-error")`), unless they are given.
   */
  readonly name: string;
  /** The control's id, when it must be other than `h.id(name)`. */
  readonly id?: string;
  readonly label: string;
  /** Help under the control, read with it. */
  readonly hint?: string | null;
  /**
   * The control's first error, or `null` while it has none. The error's line
   * is always in the page, so screen readers hear an error appear; leave it
   * out (`undefined`) for a field that can't be wrong.
   */
  readonly error?: string | null;
  /** Invalid for a reason outside the field, such as the server's refusal. Defaults to having an error. */
  readonly invalid?: boolean;
  /** More ids that describe the control, after the hint and the error, such as a server message. */
  readonly describedBy?: ReadonlyArray<string>;
  /** The hint's id; `h.id(name + "-hint")` by default. */
  readonly hintId?: string;
  /** The error's id; `h.id(name + "-error")` by default. */
  readonly errorId?: string;
  /** The wrapper's classes; `space-y-1.5` by default. */
  readonly className?: string;
  /** The hint's classes; {@link HINT} by default. */
  readonly hintClass?: string;
  /** Announce the error as it appears, for a field outside a form that names its errors elsewhere. */
  readonly errorRole?: "alert";
  /** Draws the control with its wiring, such as `h.input.attrs({ ...wiring, type: "url" })`. */
  readonly control: (wiring: FieldWiring) => C;
}

/** The ids and attributes of a field, apart from drawing it: what {@link field} wires. */
export const fieldWiring = (options: {
  readonly id: string;
  readonly hintId: string;
  readonly errorId: string;
  readonly hint?: string | null;
  readonly error?: string | null;
  readonly invalid?: boolean;
  readonly describedBy?: ReadonlyArray<string>;
}): FieldWiring => {
  const { hintId, errorId } = options;
  const hasHint = options.hint !== undefined && options.hint !== null;
  const hasError = options.error !== undefined;
  const described = [
    ...(hasHint ? [hintId] : []),
    ...(hasError ? [errorId] : []),
    ...(options.describedBy ?? []),
  ];
  const invalid = options.invalid ?? (options.error !== undefined && options.error !== null);
  return {
    id: options.id,
    "aria-invalid": invalid ? "true" : undefined,
    "aria-describedby": described.length === 0 ? undefined : described.join(" "),
  };
};

/**
 * A labelled field. Children given after it (`.children(...)` on the result)
 * follow the error, such as a warning about the value.
 */
export const field = <M, C extends View.Input<M, unknown>>(
  h: Html.H<M>,
  options: FieldOptions<C>,
) => {
  const id = options.id ?? h.id(options.name);
  const hintId = options.hintId ?? h.id(`${options.name}-hint`);
  const errorId = options.errorId ?? h.id(`${options.name}-error`);
  const wiring = fieldWiring({ ...options, id, hintId, errorId });
  return h.div.class(options.className ?? "space-y-1.5").children(
    h.label.class(LABEL).attr("for", id).children(options.label),
    options.control(wiring),
    options.hint === undefined || options.hint === null
      ? null
      : h.p
          .class(options.hintClass ?? HINT)
          .attr("id", hintId)
          .children(options.hint),
    options.error === undefined
      ? null
      : h.p.class(ERROR).attrs({ id: errorId, role: options.errorRole }).children(options.error),
  );
};

/** A validated field's first error, or `null` while it has none. */
export const firstError = <A>(state: Validation.Field<A>): string | null =>
  state._tag === "Invalid" ? state.errors[0] : null;
