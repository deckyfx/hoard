/** The link to Hoard's source code, for the About cards. */
import type { Html } from "effect/ui/html";

import { homepage } from "../../package.json" with { type: "json" };
import { icon } from "./icons.ts";

/** Where Hoard is developed. `package.json` is its only source. */
export const PROJECT_URL: string = homepage;

/** The link, opened in a new tab. */
export const projectLink = <M>(h: Html.H<M>) =>
  h.a
    .class(
      "inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-emerald-700 underline hover:text-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-300",
    )
    .attrs({ href: PROJECT_URL, target: "_blank", rel: "noopener noreferrer" })
    .children(
      "Hoard on GitHub",
      icon(h, "external", { size: "size-4" }),
      h.span.class("sr-only").children(" (opens in a new tab)"),
    );
