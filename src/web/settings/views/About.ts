/** The About card: which Hoard this server runs. */
import type { Html } from "effect/ui/html";

import { projectLink } from "../../../ui/ProjectLink.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";

/** The card, with the version from `/api/health` once it answered. */
export const aboutCard = <M>(h: Html.H<M>, version: string | null) => {
  const headingId = h.id("about-heading");
  return h.section
    .class(`${CARD} h-fit p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("Version"),
      h.p
        .class("mt-3 text-sm font-medium tabular-nums")
        .attr("data-version", "")
        .children(version === null ? "Hoard" : `Hoard v${version}`),
      h.p
        .class(`mt-1 ${HINT}`)
        .children("Self-hosted download manager. The Chrome extension is released with it."),
      h.p.class("mt-2").children(projectLink(h)),
    );
};
