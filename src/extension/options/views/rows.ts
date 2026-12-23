/** The options page's building blocks: a card of settings, and one setting's row in it. */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { CARD, HINT } from "../../../ui/tokens.ts";

/**
 * A card of settings, one row each, divided by hairlines, with an optional
 * footer for its buttons. Its heading names it for screen readers.
 */
export const settingsCard = <M>(h: Html.H<M>, title: string, titleId: string) =>
  h.section
    .class(`${CARD} rounded-2xl px-5 py-1 sm:px-7`)
    .attr("aria-labelledby", titleId)
    .children(
      h.h2
        .class(
          "pt-5 pb-1 text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400",
        )
        .attr("id", titleId)
        .children(title),
    );

/** What {@link settingRow} draws. */
export interface RowOptions<D, C> {
  /** The row's title. With `controlId`, it is the control's label. */
  readonly title: string;
  readonly controlId?: string;
  /** The description's id, which the control lists in `aria-describedby`. */
  readonly descriptionId: string;
  readonly description: D;
  readonly control: C;
  /**
   * `inline` keeps a small control (a switch) on the right at every width; a
   * wide one (a text field) moves under the words on a narrow page.
   */
  readonly layout: "inline" | "wide";
  readonly key: string;
}

/**
 * One setting: what it is and what it does on the left, its control on the
 * right, as in the system's own settings.
 */
export const settingRow = <M, D extends View.Input<M, unknown>, C extends View.Input<M, unknown>>(
  h: Html.H<M>,
  options: RowOptions<D, C>,
) => {
  const title =
    options.controlId === undefined
      ? h.h3.class("text-[0.9375rem] font-semibold").children(options.title)
      : h.label
          .class("block text-[0.9375rem] font-semibold")
          .attr("for", options.controlId)
          .children(options.title);
  const words = h.div
    .class("min-w-0")
    .children(
      title,
      h.p.class(`mt-1 ${HINT}`).attr("id", options.descriptionId).children(options.description),
    );
  return h.div
    .key(options.key)
    .class(
      options.layout === "inline"
        ? "flex items-start justify-between gap-6 border-t border-slate-200 py-5 first-of-type:border-t-0 dark:border-slate-800"
        : "grid gap-3 border-t border-slate-200 py-5 first-of-type:border-t-0 md:grid-cols-[minmax(14rem,2fr)_3fr] md:gap-10 dark:border-slate-800",
    )
    .children(
      words,
      h.div
        .class(options.layout === "inline" ? "pt-0.5" : "min-w-0 space-y-2")
        .children(options.control),
    );
};
