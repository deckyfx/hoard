/** The sidebar's live part: whether the server answers, and its version. */
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { ApiError } from "../../domain/ApiError.ts";
import type { Health } from "../../domain/Health.ts";

/**
 * Whether the server answers: a dot and words, never colour alone, and the
 * version it runs (`Hoard v0.1.0`) once it answered.
 */
export const serverState = <M>(
  h: Html.H<M>,
  result: AsyncResult.AsyncResult<Health, ApiError>,
  rail: boolean,
) => {
  const version = result._tag === "Success" ? `Hoard v${result.value.version}` : null;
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
    .attrs({
      role: "status",
      title: rail ? (version === null ? text : `${text} · ${version}`) : undefined,
    })
    .children(
      h.span
        .class(
          `size-2 shrink-0 rounded-full ${tone} ${result._tag === "Success" ? "server-up" : ""}`,
        )
        .attr("aria-hidden", "true"),
      h.span.class(rail ? "sr-only" : "truncate").children(text),
      version === null
        ? null
        : h.span
            .class(rail ? "sr-only" : "ml-auto shrink-0 tabular-nums text-slate-500")
            .attr("data-version", "")
            .children(rail ? ` · ${version}` : version),
    );
};
