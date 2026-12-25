/**
 * The parts of the main panel every page draws, top to bottom: the top bar,
 * the view header, the scrolling content and the status bar. Plain view
 * functions, so a page keeps its own Model and only shares the look.
 */
import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { button } from "../../ui/IconButton.ts";
import { icon } from "../../ui/icons.ts";
import { FOCUS } from "../../ui/tokens.ts";
import { AppRoute } from "../routes.ts";

/** A phone-sized window, where pages use their compact top bar. `styles.css` uses the same width. */
export const PHONE = "(width < 40rem)";

/** The panel's rows: top bar, view header, content, status bar. */
export const panel = <M, R>(h: Html.H<M>, ...children: ReadonlyArray<View.Input<M, R>>) =>
  h.div.class("panel-body").children(...children);

/**
 * The top bar. On a narrow screen it starts with the button that opens the
 * navigation drawer; CSS hides that button once the sidebar shows.
 */
export const topBar = <M>(
  h: Html.H<M>,
  openNavigation: M,
  ...children: ReadonlyArray<View.Input<M, never>>
) =>
  h.header.class("top-bar").children(
    h.div.class("nav-toggle").children(
      button(h, {
        kind: "icon",
        ghost: true,
        label: "Open navigation",
        icon: "menu",
        onClick: openNavigation,
        attrs: { "aria-haspopup": "dialog" },
      }),
    ),
    ...children,
  );

/** On a narrow screen, a settings page's way back to the list of them; the sidebar has the menu elsewhere. */
export const settingsLink = <M>(h: Html.H<M>) =>
  h.a
    .class(
      `settings-link min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-700 dark:text-slate-200 pointer-coarse:min-h-11 ${FOCUS}`,
    )
    .attr("href", AppRoute.Settings.href())
    .children(icon(h, "back", { size: "size-4" }), "Settings");

/** A thin vertical rule between groups of a bar. */
export const separator = <M>(h: Html.H<M>) =>
  h.span
    .class("mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700")
    .attrs({ role: "separator", "aria-orientation": "vertical" });

/** The view's title as the page's `h1`, and a summary line under it. */
export const viewHeader = <M>(
  h: Html.H<M>,
  title: string,
  summary: View.Input<M, never>,
  ...aside: ReadonlyArray<View.Input<M, never>>
) =>
  h.div.class("view-header").children(
    h.div
      .class("min-w-0")
      .children(
        h.h1.class("truncate text-xl font-semibold tracking-tight").children(title),
        h.p
          .class("mt-0.5 truncate text-sm text-slate-500 tabular-nums dark:text-slate-400")
          .children(summary),
      ),
    // Kept for later: view options sit here.
    h.div.class("ml-auto flex shrink-0 items-center gap-2").children(...aside),
  );

/** The bottom line of the panel: small and muted, left and right. */
export const statusBar = <M>(
  h: Html.H<M>,
  left: ReadonlyArray<View.Input<M, never>>,
  right: ReadonlyArray<View.Input<M, never>> = [],
) =>
  h.footer
    .class("status-bar")
    .children(
      h.p.class("flex min-w-0 items-center gap-x-3 truncate").children(...left),
      h.p.class("ml-auto flex shrink-0 items-center gap-x-3").children(...right),
    );

/** What {@link searchField} draws. */
export interface SearchOptions<M> {
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => M;
  /** Names the input, so a shortcut can focus it. */
  readonly ref: Renderer.Ref<HTMLInputElement>;
}

/**
 * The search field at the right of the top bar, inside a `search` landmark,
 * with its `/` shortcut shown. Filtering happens as the person types.
 */
export const searchField = <M>(h: Html.H<M>, options: SearchOptions<M>) =>
  h.search.class("search-field").children(
    h.label.class("sr-only").attr("for", h.id("search")).children(options.label),
    h.span
      .class("pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-400")
      .children(icon(h, "search", { size: "size-4" })),
    h.input
      .ref(options.ref)
      .class("search-input")
      .attrs({
        id: h.id("search"),
        type: "search",
        placeholder: options.label,
        autocomplete: "off",
        spellcheck: "false",
        enterkeyhint: "search",
        "aria-keyshortcuts": "/ Control+K Meta+K",
      })
      .value(options.value)
      .on("input", ({ value }) => options.onInput(value)),
    h.kbd.class("search-kbd").attr("aria-hidden", "true").children("/"),
  );
