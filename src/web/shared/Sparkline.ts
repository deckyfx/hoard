/**
 * A sparkline: a small line of recent values, drawn as inline SVG with no
 * chart library. The line is the de-emphasised ink and the newest value a dot
 * in the accent, so the trend reads at a glance and the current value stands out.
 */
import type { Html } from "effect/ui/html";

/** Samples kept: a minute of polls, one every 1.5 s. */
export const SAMPLES_KEPT = 40;

/** `samples` with `value` added at the end, keeping the newest {@link SAMPLES_KEPT}. */
export const pushSample = (
  samples: ReadonlyArray<number>,
  value: number,
  kept = SAMPLES_KEPT,
): ReadonlyArray<number> => [...samples, Math.max(0, value)].slice(-kept);

/**
 * The least the scale reaches, in bytes per second: below it a line of small
 * values stays low and flat, rather than filling the card with noise.
 */
export const SCALE_FLOOR = 64 * 1024;

/** A point of the line, in the box's own units. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * The window the line shows: always {@link SAMPLES_KEPT} values, the newest
 * last. Until a minute of samples exists, the start is padded with zeros, so
 * the line always spans the whole card and never changes its step.
 */
export const sampleWindow = (
  samples: ReadonlyArray<number>,
  kept = SAMPLES_KEPT,
): ReadonlyArray<number> => {
  const recent = samples.slice(-kept);
  return [...Array.from({ length: kept - recent.length }, () => 0), ...recent];
};

/**
 * Where each value of the window sits in a `width` by `height` box: evenly
 * spread from the left edge to the right one, and scaled to the window's
 * largest value, or to {@link SCALE_FLOOR} when every value is below it.
 * Nothing moving lies on the bottom.
 */
export const sparklinePoints = (
  samples: ReadonlyArray<number>,
  width: number,
  height: number,
  kept = SAMPLES_KEPT,
  floor = SCALE_FLOOR,
): ReadonlyArray<Point> => {
  const window = sampleWindow(samples, kept);
  const scale = Math.max(floor, ...window);
  const step = width / Math.max(1, kept - 1);
  const inset = 2;
  const usable = height - inset * 2;
  return window.map((value, index) => ({
    x: Number((index * step).toFixed(2)),
    y: Number((inset + usable - (value / scale) * usable).toFixed(2)),
  }));
};

/**
 * A smooth path through `points`: a quadratic curve to each midpoint, with
 * the points as control points, so the line bends without overshooting.
 */
export const smoothPath = (points: ReadonlyArray<Point>): string => {
  const [first, ...rest] = points;
  if (first === undefined) return "";
  const last = rest.at(-1);
  if (last === undefined) return `M${first.x},${first.y}`;
  const parts = [`M${first.x},${first.y}`];
  rest.slice(0, -1).forEach((point, index) => {
    const next = rest[index + 1] ?? point;
    const midX = Number(((point.x + next.x) / 2).toFixed(2));
    const midY = Number(((point.y + next.y) / 2).toFixed(2));
    parts.push(`Q${point.x},${point.y} ${midX},${midY}`);
  });
  parts.push(`L${last.x},${last.y}`);
  return parts.join(" ");
};

/**
 * Draws the last minute of `samples` across the whole box, as a smooth line
 * with a soft area under it. `label` is its accessible name, which says in
 * words what the line shows.
 */
export const sparkline = <M>(
  h: Html.H<M>,
  samples: ReadonlyArray<number>,
  label: string,
  { width = 200, height = 36 }: { readonly width?: number; readonly height?: number } = {},
) => {
  const points = sparklinePoints(samples, width, height);
  const line = smoothPath(points);
  return h.svg
    .class("sparkline block h-9 w-full overflow-visible")
    .attrs({
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: "none",
      role: "img",
      "aria-label": label,
    })
    .children(
      h.path.class("sparkline-area").attrs({ d: `${line} L${width},${height} L0,${height} Z` }),
      h.path.class("sparkline-line").attrs({ d: line }),
    );
};
