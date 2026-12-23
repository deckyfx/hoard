/**
 * A job's progress bar, for the dashboard and the extension. A track and a
 * fill moved with `transform`, so a new value glides from the last one
 * instead of jumping (`.meter-glide` in `ui.css`, about one poll long); a
 * transfer of unknown size sweeps a segment along the track instead.
 *
 * It reads as a `progressbar` with `aria-valuenow` and a name. The glide runs
 * only while a job keeps moving: a value that comes after a stop (paused,
 * queued, a restart) draws a new fill at once, so a reset never animates
 * backwards, and each job has its own bar.
 */
import type { Html } from "effect/ui/html";

import type { Job, JobState } from "../domain/Job.ts";

/** States whose fill glides between values: the job is moving, or just finished moving. */
const GLIDING: ReadonlySet<JobState> = new Set(["downloading", "post-processing", "done"]);

/**
 * Whether a bar in `state` glides to its next value. A job that stopped or
 * waits shows a still bar; when it moves again its fill is drawn afresh, so
 * a value lower than before (a download that restarted) does not run back.
 */
export const glides = (state: JobState): boolean => GLIDING.has(state);

/**
 * The key of the fill. It changes between a still and a moving bar, so the
 * host draws a new fill instead of animating the old one from its last value.
 */
export const fillKey = (state: JobState): string => (glides(state) ? "glide" : "still");

/** Percent done, or `null` when the size is unknown. */
export const percentOf = ({
  state,
  sizeBytes,
  doneBytes,
}: Pick<Job, "state" | "sizeBytes" | "doneBytes">): number | null =>
  state === "done"
    ? 100
    : sizeBytes === null || sizeBytes === 0
      ? null
      : Math.min(100, Math.floor((doneBytes / sizeBytes) * 100));

/** A percentage kept between 0 and 100. */
export const clampPercent = (value: number): number =>
  Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;

/** Where the fill sits for `percent`: slid left by what is still to come. */
export const fillTransform = (percent: number): string =>
  `translateX(${clampPercent(percent) - 100}%)`;

/** What {@link meter} draws. */
export interface MeterOptions {
  /** The bar's accessible name, such as `Progress of ubuntu.iso`. */
  readonly label: string;
  /** Percent done, or `null` when the size is unknown. */
  readonly percent: number | null;
  /** The job's state: it tints the fill and decides the glide. */
  readonly state: JobState;
  /** A thinner bar, for a table row. */
  readonly thin?: boolean;
}

/**
 * The bar. With no percent, a running job's bar sweeps (indeterminate, no
 * `aria-valuenow`); any other job's shows 0.
 */
export const meter = <M>(h: Html.H<M>, options: MeterOptions) => {
  const sweeping = options.percent === null && options.state === "downloading";
  const percent = clampPercent(options.percent ?? 0);
  const track = h.div.class("meter", options.thin === true && "meter-thin").attrs({
    role: "progressbar",
    "aria-label": options.label,
    "aria-valuemin": "0",
    "aria-valuemax": "100",
    "aria-valuenow": sweeping ? undefined : String(percent),
    "data-state": options.state,
    "data-indeterminate": sweeping ? "" : undefined,
  });
  return sweeping
    ? track.key("sweep")
    : track.key("bar").children(
        h.span
          .key(fillKey(options.state))
          .class("meter-fill", glides(options.state) && "meter-glide")
          .attr("aria-hidden", "true")
          .style({ transform: fillTransform(percent) }),
      );
};
