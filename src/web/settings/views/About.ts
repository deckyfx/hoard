/** The About card: which Hoard this server runs. */
import { CARD, HINT } from "../../../ui/tokens.ts";
import type { H } from "../components/model.ts";

/** The card, with the version from `/api/health` once it answered. */
export const aboutCard = (h: H, version: string | null) => {
  const headingId = h.id("about-heading");
  return h.section
    .class(`${CARD} h-fit p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("About"),
      h.p
        .class("mt-3 text-sm font-medium tabular-nums")
        .attr("data-version", "")
        .children(version === null ? "Hoard" : `Hoard v${version}`),
      h.p
        .class(`mt-1 ${HINT}`)
        .children("Self-hosted download manager. The Chrome extension is released with it."),
    );
};
