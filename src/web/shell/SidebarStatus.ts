/** The sidebar's live parts: the total speed card and whether the server answers. */
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { ApiError } from "../../domain/ApiError.ts";
import type { Health } from "../../domain/Health.ts";
import { speedParts } from "../shared/format.ts";
import { sparkline } from "../shared/Sparkline.ts";

/** What the speed card shows. */
export interface SpeedFacts {
  readonly samples: ReadonlyArray<number>;
  readonly bps: number;
  readonly downloading: number;
  readonly queued: number;
}

/** The total speed: a large number, a sparkline of the last minute and what runs. */
export const speedCard = <M>(
  h: Html.H<M>,
  speed: SpeedFacts | null,
  rail: boolean,
  prefix: string,
) => {
  const [value, unit] = speedParts(speed?.bps ?? 0);
  const titleId = h.id(prefix, "speed-title");
  if (rail) {
    return h.section
      .class("speed-card speed-card-rail")
      .attrs({ "aria-labelledby": titleId, title: `Total speed ${value} ${unit}` })
      .children(
        h.h2.class("sr-only").attr("id", titleId).children("Total speed"),
        h.p
          .class("flex flex-col items-center leading-none tabular-nums")
          .children(
            h.span.class("text-sm font-semibold text-slate-900 dark:text-white").children(value),
            h.span.class("mt-0.5 text-[0.625rem] text-slate-500").children(unit),
          ),
      );
  }
  const peak = Math.max(0, ...(speed?.samples ?? []));
  const [peakValue, peakUnit] = speedParts(peak);
  return h.section
    .class("speed-card")
    .attr("aria-labelledby", titleId)
    .children(
      h.h2
        .class(
          "text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400",
        )
        .attr("id", titleId)
        .children("Total speed"),
      h.p
        .class("mt-1 flex items-baseline gap-1 tabular-nums")
        .children(
          h.span
            .class("text-2xl font-semibold tracking-tight text-slate-950 dark:text-white")
            .children(value),
          h.span.class("text-sm text-slate-500 dark:text-slate-400").children(unit),
        ),
      h.div
        .class("mt-2")
        .children(
          sparkline(
            h,
            speed?.samples ?? [],
            `Total speed over the last minute, peak ${peakValue} ${peakUnit}`,
          ),
        ),
      h.p
        .class("mt-2 text-xs text-slate-500 tabular-nums dark:text-slate-400")
        .children(
          speed === null ? "…" : `${speed.downloading} downloading · ${speed.queued} queued`,
        ),
    );
};

/** Whether the server answers: a dot and words, never colour alone. */
export const serverState = <M>(
  h: Html.H<M>,
  result: AsyncResult.AsyncResult<Health, ApiError>,
  rail: boolean,
) => {
  const [tone, text] =
    result._tag === "Initial"
      ? (["bg-slate-400", "Checking server"] as const)
      : result._tag === "Failure"
        ? (["bg-red-600 dark:bg-red-400", "Can't reach the server"] as const)
        : (["bg-emerald-500 dark:bg-emerald-400", "Server up"] as const);
  return h.p
    .class(
      `flex min-h-8 items-center gap-2 px-2.5 text-xs text-slate-600 dark:text-slate-400 ${
        rail ? "justify-center" : ""
      }`,
    )
    .attrs({ role: "status", title: rail ? text : undefined })
    .children(
      h.span
        .class(
          `size-2 shrink-0 rounded-full ${tone} ${result._tag === "Success" ? "server-up" : ""}`,
        )
        .attr("aria-hidden", "true"),
      h.span.class(rail ? "sr-only" : "truncate").children(text),
    );
};
