/** One card of the Tools page: what it is for, the program that does it, its version, where it comes from and whether it runs. */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { TOOL_ENV_VARS, type ToolInfo, type ToolRelease } from "../../../domain/Tools.ts";
import { icon } from "../../../ui/icons.ts";
import { Notice } from "../../../ui/Notice.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";

/** Where the program comes from, in words. */
export const sourceText = (tool: ToolInfo): string => {
  switch (tool.source) {
    case "env":
      return `Set by ${TOOL_ENV_VARS[tool.id]}`;
    case "path":
      return "Found on the PATH";
    case "image":
      return "From the Hoard image";
  }
};

/** How a program that does not run is named before its reason. */
const TROUBLE: Readonly<Record<"missing" | "broken", string>> = {
  missing: "Not found.",
  broken: "Does not run.",
};

/** One fact of the card: a term and its value. */
const fact = <M>(h: Html.H<M>, term: string, value: View.Input<M, never>) =>
  h.div.children(
    h.dt.class("text-xs font-medium text-slate-500 dark:text-slate-400").children(term),
    h.dd.class("mt-0.5 text-sm").children(value),
  );

/**
 * The release the image's copy came from: its tag and the day it was published.
 * The day is the UTC date it was published, so it reads the same in every timezone.
 */
const releaseView = <M>(h: Html.H<M>, release: ToolRelease) =>
  h.span
    .attr("data-release", "")
    .children(
      h.span.class("font-mono").children(release.tag),
      ", published ",
      h.time.attr("datetime", release.publishedAt).children(release.publishedAt.slice(0, 10)),
    );

/**
 * What the Release fact says when no `tool.json` names one: the image's aria2
 * is Debian's package; any other copy has no release Hoard knows of.
 */
export const noRelease = (tool: ToolInfo): string =>
  tool.id === "aria2" && tool.source === "image" ? "Debian package" : "None recorded";

/** The card of one program. */
export const toolCard = <M>(h: Html.H<M>, tool: ToolInfo) => {
  const headingId = h.id("tool-heading", tool.id);
  return h.section
    .key(tool.id)
    .class(`${CARD} h-fit p-5`)
    .attrs({ "aria-labelledby": headingId, "data-tool": tool.id })
    .children(
      // What it is for first, then the program that does it: "Streaming sites: yt-dlp".
      h.h2
        .class("flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold")
        .attr("id", headingId)
        .children(
          tool.role,
          h.span.class("sr-only").children(": "),
          h.span
            .class(
              "rounded-md bg-slate-100 px-2 py-0.5 font-mono text-sm font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300",
            )
            .attr("data-tool-name", "")
            .children(tool.name),
        ),
      // The same four columns on every card, so the facts line up from card to card.
      h.dl.class("mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4").children(
        fact(
          h,
          "Version",
          h.span
            .class("font-mono tabular-nums")
            .attr("data-version", "")
            .children(tool.version ?? "Unknown"),
        ),
        fact(h, "Source", sourceText(tool)),
        fact(h, "Release", tool.release === null ? noRelease(tool) : releaseView(h, tool.release)),
        fact(
          h,
          "Status",
          tool.status === "ok"
            ? h.span
                .class(
                  "inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400",
                )
                .children(icon(h, "done", { size: "size-4" }), "Working")
            : h.span
                .class("font-medium text-red-700 dark:text-red-400")
                .children(tool.status === "missing" ? "Missing" : "Broken"),
        ),
      ),
      tool.status === "ok"
        ? null
        : Notice(h, "danger", { className: "mt-4" }).children(
            h.strong.children(TROUBLE[tool.status]),
            " ",
            tool.reason ?? "",
          ),
      // aria2 has no update of its own: the image's copy follows the image. A copy set by its
      // variable or found on the PATH is not the image's. The others say nothing about updates yet.
      tool.id === "aria2" && tool.source === "image"
        ? h.p.class(`mt-4 ${HINT}`).children("Updated with the Hoard image.")
        : null,
    );
};
