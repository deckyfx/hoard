/** Whether finished downloads go to their category's folder: one switch, saved as it is turned. */
import { toggleSwitch } from "../../../ui/Switch.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { CategoriesMessage, type H } from "../components/model.ts";

/** The card. `on` is `undefined` while the settings are not known. */
export const sortCard = (h: H, on: boolean | undefined) => {
  const id = h.id("sort");
  const hint = h.id("sort-hint");
  return h.section.class(`${CARD} flex items-start justify-between gap-6 p-5`).children(
    h.div
      .class("min-w-0 space-y-1")
      .children(
        h.label
          .class("text-base font-semibold")
          .attr("for", id)
          .children("Sort downloads into folders"),
        h.p
          .class(HINT)
          .attr("id", hint)
          .children(
            "A finished download goes to its category's folder, inside the download folder. This is for new downloads: files that are there already stay where they are.",
          ),
      ),
    toggleSwitch(h, {
      id,
      checked: on ?? false,
      disabled: on === undefined,
      describedBy: hint,
      onChange: CategoriesMessage.ToggledSort({ on: on !== true }),
    }),
  );
};
