/** What the cards and dialogs of plugins share. */
import { icon } from "../../../ui/icons.ts";
import { FOCUS } from "../../../ui/tokens.ts";
import type { H } from "../components/model.ts";

/** The repository of a plugin, as a link that opens beside the dashboard. */
export const sourceLink = (h: H, source: string) =>
  h.a
    .class(
      `inline-flex items-center gap-1 rounded break-all text-emerald-700 underline underline-offset-2 dark:text-emerald-400 ${FOCUS}`,
    )
    .attrs({ href: `https://github.com/${source}`, target: "_blank", rel: "noreferrer" })
    .children(
      source,
      icon(h, "external", { size: "size-3.5" }),
      h.span.class("sr-only").children(" (opens in a new tab)"),
    );

/** Hosts a plugin is for, as small labels; those in `added` are marked as new. */
export const siteList = (h: H, match: ReadonlyArray<string>, added: ReadonlyArray<string> = []) =>
  h.ul.class("flex flex-wrap gap-1.5").children(
    match.map((host) =>
      h.li
        .key(host)
        .class(
          "rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs break-all text-slate-700 dark:bg-slate-800 dark:text-slate-300",
        )
        .children(
          host,
          added.includes(host)
            ? h.strong.class("font-semibold text-amber-800 dark:text-amber-300").children(" new")
            : null,
        ),
    ),
  );
