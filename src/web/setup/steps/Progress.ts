/** What every step shares: the progress indicator above the card, and the step's heading. */
import { icon } from "../../../ui/icons.ts";
import { HINT } from "../../../ui/tokens.ts";
import { type H, STEPS, StepHeading, type Step } from "../components/model.ts";

/** The progress indicator: one segment per step, the current one named in words. */
export const progress = (h: H, current: typeof Step.Type) => {
  const index = STEPS.findIndex((entry) => entry.step === current);
  return h.nav
    .class("w-full max-w-xl")
    .attr("aria-label", "Setup progress")
    .children(
      h.p
        .class("mb-2 flex items-baseline justify-between text-sm")
        .children(
          h.span.class("font-medium").children(`Step ${index + 1} of ${STEPS.length}`),
          h.span.class(HINT).children(STEPS[index]?.label ?? ""),
        ),
      h.ol.class("grid grid-cols-4 gap-2").children(
        STEPS.map(({ step, label }, position) => {
          const reached = position <= index;
          const finished = position < index;
          return h.li
            .key(step)
            .attr("aria-current", step === current ? "step" : undefined)
            .class("min-w-0")
            .children(
              h.span
                .class(
                  `block h-1.5 rounded-full ${
                    reached
                      ? "bg-emerald-700 dark:bg-emerald-400"
                      : "bg-slate-300 dark:bg-slate-700"
                  }`,
                )
                .attr("aria-hidden", "true"),
              h.span
                .class(
                  `mt-1.5 flex items-center gap-1 text-xs ${
                    step === current
                      ? "font-semibold text-slate-950 dark:text-white"
                      : "text-slate-600 dark:text-slate-400"
                  }`,
                )
                .children(
                  finished ? icon(h, "check", { size: "size-3.5" }) : null,
                  h.span.class("truncate").children(label),
                  finished ? h.span.class("sr-only").children("(done)") : null,
                ),
            );
        }),
      ),
    );
};

/** A step's heading, focused when the step opens. */
export const heading = (h: H, id: string, text: string) =>
  h.h1
    .ref(StepHeading)
    .class("text-xl font-semibold outline-none")
    .attrs({ id: h.id(id), tabindex: "-1" })
    .children(text);
