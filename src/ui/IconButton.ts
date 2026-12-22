/**
 * One button for every page, in three kinds that share height, radius, focus
 * ring and tones:
 *
 * - `icon`: a universal glyph alone, for actions that repeat per row or sit
 *   in a toolbar (pause, copy, sign out). `label` is its accessible name and
 *   its tooltip.
 * - `icon-text`: the glyph and `label`, for the action that commits a form
 *   or confirms something destructive.
 * - `text`: `label` alone, for a way out of a dialog or a choice among named
 *   options.
 */
import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import { icon, type IconName } from "./icons.ts";

/** How a button shows itself. */
export type ButtonKind = "icon" | "icon-text" | "text";

/** What a button's colour says. */
export type ButtonTone = "neutral" | "primary" | "danger";

/** What {@link button} draws. */
export interface ButtonOptions<M> {
  readonly kind: ButtonKind;
  /** Always required: the visible text, or the accessible name and tooltip of an icon. */
  readonly label: string;
  /** Required unless `kind` is `text`. */
  readonly icon?: IconName;
  readonly tone?: ButtonTone;
  readonly type?: "button" | "submit";
  /** Sent on click; leave out for a submit button, whose form sends its own. */
  readonly onClick?: M;
  /** Working: the glyph turns into a spinner, and the button waits. */
  readonly busy?: boolean;
  /** The text while busy, such as `Signing in…`. */
  readonly busyLabel?: string;
  readonly disabled?: boolean;
  /** A toggle's state, as `aria-pressed`. */
  readonly pressed?: boolean;
  /** Focused when a dialog opens: the safe answer of a question. */
  readonly autofocus?: boolean;
  /**
   * Identifies the button among its siblings, and names its tooltip's id. A
   * button that repeats, as in a list's rows, needs a key that holds the row's
   * own id, or every row's `interestfor` would point at the first row's hint.
   */
  readonly key?: string;
  /** More classes, such as `w-full`. */
  readonly className?: string;
  /**
   * Disabled, but still focusable and announced as `aria-disabled`, as a
   * toolbar's buttons are so the arrow keys still reach them. Clicks are
   * dropped while it is set.
   */
  readonly softDisabled?: boolean;
  /** Borderless, for a dense toolbar or a table row. Icon buttons only. */
  readonly ghost?: boolean;
  /** An icon button filled with its tone, for a main action that must fit a phone's top bar. */
  readonly filled?: boolean;
  /** More attributes, such as `popovertarget` or `aria-haspopup` for a menu button. */
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  /** Names the button, so a Command can focus it, as when a dialog it opened closes. */
  readonly ref?: Renderer.Ref<HTMLButtonElement>;
}

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:focus-visible:outline-emerald-400";

/** Shared by every kind: 40 px high, 44 px on touch screens. */
const BASE = `inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors select-none pointer-coarse:min-h-11 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-busy:cursor-progress ${FOCUS}`;

const SHAPE: Readonly<Record<ButtonKind, string>> = {
  icon: "size-10 pointer-coarse:size-11",
  "icon-text": "py-2 pr-4 pl-3",
  text: "px-4 py-2",
};

const OUTLINED =
  "border border-slate-300 bg-white shadow-xs hover:bg-slate-100 active:bg-slate-200 aria-pressed:bg-slate-200 dark:border-slate-600 dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 dark:aria-pressed:bg-slate-600";

const TONE: Readonly<Record<ButtonTone, { readonly solid: string; readonly glyph: string }>> = {
  neutral: {
    solid: `${OUTLINED} text-slate-800 dark:text-slate-100`,
    glyph: `${OUTLINED} text-slate-700 dark:text-slate-200`,
  },
  primary: {
    solid:
      "bg-emerald-700 text-white shadow-xs hover:bg-emerald-800 active:bg-emerald-900 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400 dark:active:bg-emerald-300",
    glyph: `${OUTLINED} text-emerald-700 dark:text-emerald-400`,
  },
  // An icon alone stays quiet in a list of rows; its colour and tooltip warn.
  danger: {
    solid:
      "bg-red-700 text-white shadow-xs hover:bg-red-800 active:bg-red-900 dark:bg-red-500 dark:text-slate-950 dark:hover:bg-red-400 dark:active:bg-red-300",
    glyph:
      "border border-slate-300 bg-white text-red-700 shadow-xs hover:border-red-300 hover:bg-red-50 active:bg-red-100 dark:border-slate-600 dark:bg-slate-800 dark:text-red-400 dark:hover:border-red-800 dark:hover:bg-red-950",
  },
};

/** A borderless icon button's colours, by tone. */
const GHOST: Readonly<Record<ButtonTone, string>> = {
  neutral:
    "text-slate-600 hover:bg-slate-900/6 hover:text-slate-900 active:bg-slate-900/10  dark:text-slate-300 dark:hover:bg-white/8 dark:hover:text-white dark:active:bg-white/12",
  primary:
    "text-emerald-700 hover:bg-emerald-600/10 active:bg-emerald-600/15 dark:text-emerald-400 dark:hover:bg-emerald-400/10",
  danger:
    "text-red-700 hover:bg-red-600/10 active:bg-red-600/15 dark:text-red-400 dark:hover:bg-red-400/10",
};

/** The classes of a button, for a link or a label that must look like one. */
export const buttonClass = (
  kind: ButtonKind,
  tone: ButtonTone = "neutral",
  ghost = false,
  filled = false,
): string =>
  `${BASE} ${SHAPE[kind]} ${
    kind === "icon" && !filled ? (ghost ? GHOST[tone] : TONE[tone].glyph) : TONE[tone].solid
  }`;

/**
 * Whether the browser shows hint popovers on interest (hover, focus, long
 * press) by itself. Asked per button, so a test can stand in a browser that
 * has it; outside a browser it is false.
 */
export const nativeHints = (): boolean =>
  typeof HTMLButtonElement !== "undefined" && "interestForElement" in HTMLButtonElement.prototype;

/**
 * A button of {@link ButtonKind}. An icon button's tooltip is a
 * `popover="hint"` opened by `interestfor` where the browser has both, and
 * the browser's own `title` elsewhere. Either matches the accessible name,
 * so screen readers say it once.
 */
export const button = <M>(h: Html.H<M>, options: ButtonOptions<M>) => {
  const { kind, label, tone = "neutral", busy = false } = options;
  const hint = kind === "icon" && nativeHints() ? h.id("hint", options.key ?? label) : undefined;
  const glyph =
    busy || options.icon !== undefined
      ? icon(h, busy ? "loading" : (options.icon ?? "loading"), {
          size: kind === "icon" ? "size-5" : "size-4.5",
          spin: busy,
        })
      : null;
  const text = busy && options.busyLabel !== undefined ? options.busyLabel : label;
  const soft = options.softDisabled ?? false;
  const element = h.button
    .class(
      `${buttonClass(kind, tone, options.ghost ?? false, options.filled ?? false)} ${options.className ?? ""}`,
    )
    .attrs({
      ...options.attrs,
      type: options.type ?? "button",
      "aria-label": kind === "icon" ? label : undefined,
      title: kind === "icon" && hint === undefined ? label : undefined,
      interestfor: hint,
      "aria-pressed":
        options.pressed === undefined ? undefined : options.pressed ? "true" : "false",
      "aria-busy": busy ? "true" : undefined,
      autofocus: options.autofocus ? "" : undefined,
      "aria-disabled": soft ? "true" : undefined,
    })
    .disabled((options.disabled ?? false) || busy)
    .children(kind === "text" ? null : glyph, kind === "icon" ? null : text);
  const named = options.ref === undefined ? element : element.ref(options.ref);
  const clickable =
    options.onClick === undefined || soft ? named : named.on("click", options.onClick);
  const shown =
    hint === undefined
      ? clickable
      : h.span
          .class("contents")
          .children(
            clickable,
            h.span.class("hint").attrs({ id: hint, popover: "hint" }).children(label),
          );
  return options.key === undefined ? shown : shown.key(options.key);
};
