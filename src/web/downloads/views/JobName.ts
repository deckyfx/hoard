/** A download's name on one line, which scrolls to its end when it does not fit. */
import type { H } from "../components/model.ts";

/** Seconds a scroll takes for each character, so a longer name doesn't run faster. */
const SECONDS_PER_CHARACTER = 0.055;

/**
 * The name inside `box`, which gets the `marquee` class: cut with an ellipsis,
 * and moved by CSS only while it is too long for its box. In the list it moves
 * while its row is pointed at or focused; with `data-moving` it always does.
 * The whole name stays in the page for find, copy and screen readers.
 */
export const scrollingName = (h: H, name: string) =>
  h.span
    .class("marquee-text")
    .style({ "--marquee-duration": `${Math.max(3, name.length * SECONDS_PER_CHARACTER)}s` })
    .children(name);
