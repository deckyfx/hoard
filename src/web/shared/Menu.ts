/**
 * A popup menu: a button and the list of commands it opens, as a native
 * `popover="auto"` placed right after the button and anchored to it with
 * CSS anchor positioning (`.menu` in `styles.css`). The browser gives the
 * top layer, Escape and light dismiss; `focusgroup` (or the fallback in
 * `focusgroup.ts`) gives the arrow keys.
 *
 * The caller's Model says which menu is open and follows the popover's
 * `toggle`, so `aria-expanded` and the items always match what shows.
 */
import type { Html } from "effect/ui/html";

import { button, type ButtonKind, type ButtonTone } from "../../ui/IconButton.ts";
import { icon, type IconName } from "../../ui/icons.ts";

/** One command of a menu. */
export interface MenuItem<M> {
  readonly label: string;
  readonly icon?: IconName;
  readonly tone?: "neutral" | "danger";
  readonly onClick: M;
  /** A choice of a set, such as a theme: drawn and announced as checked. */
  readonly checked?: boolean;
  /** A separator above the item. */
  readonly separated?: boolean;
  /** Nothing it applies to right now: shown, but skipped by the arrow keys and not clickable. */
  readonly disabled?: boolean;
}

/** What {@link menu} draws. */
export interface MenuOptions<M> {
  /** Unique on the page, such as `row-menu:<job id>`. */
  readonly id: string;
  readonly open: boolean;
  /** The Model follows the popover with this. */
  readonly onToggle: (open: boolean) => M;
  readonly trigger: {
    readonly kind: ButtonKind;
    readonly label: string;
    readonly icon?: IconName;
    readonly tone?: ButtonTone;
    readonly ghost?: boolean;
    readonly className?: string;
  };
  readonly items: ReadonlyArray<MenuItem<M>>;
  /**
   * A line above the items, such as a file's whole name, which a row may have
   * cut short. Hidden from screen readers: the trigger already names the menu.
   */
  readonly heading?: string;
  /** Placement: below the trigger's end edge, or above its start edge (a sidebar footer). */
  readonly placement?: "below" | "above";
}

const ITEM =
  "menu-item flex w-full min-h-9 pointer-coarse:min-h-11 items-center gap-2.5 rounded-md px-2.5 text-left text-sm font-medium whitespace-nowrap outline-none disabled:cursor-not-allowed disabled:opacity-45";

/** The button, then its popover with the items. */
export const menu = <M>(h: Html.H<M>, options: MenuOptions<M>) => {
  const popoverId = h.id("menu", options.id);
  const triggerId = h.id("menu-trigger", options.id);
  const hasChecks = options.items.some((item) => item.checked !== undefined);
  return h.div.class("contents").children(
    button(h, {
      ...options.trigger,
      key: `trigger:${options.id}`,
      attrs: {
        id: triggerId,
        popovertarget: popoverId,
        "aria-haspopup": "menu",
        "aria-expanded": options.open ? "true" : "false",
      },
    }),
    h.div
      .key(`popover:${options.id}`)
      .class(`menu ${options.placement === "above" ? "menu-above" : ""}`)
      .attrs({ id: popoverId })
      .popover("auto", options.open)
      .on("toggle", ({ open }) => options.onToggle(open))
      .children(
        options.heading === undefined
          ? null
          : h.p.class("menu-heading").attr("aria-hidden", "true").children(options.heading),
        h.div
          .class("flex flex-col gap-0.5")
          .attrs({ focusgroup: "menu nomemory", "aria-labelledby": triggerId })
          .children(
            options.items.flatMap((item) => [
              item.separated
                ? h.hr
                    .key(`rule:${item.label}`)
                    .class("my-1 border-slate-200 dark:border-slate-700")
                    .attr("aria-hidden", "true")
                : null,
              h.button
                .key(item.label)
                .class(
                  `${ITEM} ${
                    item.tone === "danger"
                      ? "text-red-700 dark:text-red-400"
                      : "text-slate-700 dark:text-slate-200"
                  }`,
                )
                .attrs({
                  type: "button",
                  disabled: item.disabled === true ? "" : undefined,
                  // Closes the menu as the command runs.
                  popovertarget: popoverId,
                  popovertargetaction: "hide",
                  role: item.checked === undefined ? undefined : "menuitemradio",
                  "aria-checked":
                    item.checked === undefined ? undefined : item.checked ? "true" : "false",
                })
                .on("click", item.onClick)
                .children(
                  item.icon === undefined
                    ? hasChecks
                      ? h.span.class("size-4 shrink-0").attr("aria-hidden", "true")
                      : null
                    : icon(h, item.icon, { size: "size-4" }),
                  h.span.class("flex-1").children(item.label),
                  item.checked === true ? icon(h, "check", { size: "size-4" }) : null,
                ),
            ]),
          ),
      ),
  );
};
