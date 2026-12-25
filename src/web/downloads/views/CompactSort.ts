/** The card layout's Sort control. */
import type { DownloadsRoute } from "../../routes.ts";
import { menu } from "../../shared/Menu.ts";
import { DownloadsMessage, type H, type Model } from "../components/model.ts";
import { FIRST_DIRECTION, SORT_LABEL, SortDirection, sortKeysOf, sortOf } from "../sort.ts";

/** The id of the sort control's menu, among the rows' menus. */
export const SORT_MENU = "::sort";

/**
 * The cards have no column heads, so the view header gets a Sort button whose
 * menu picks the column and the direction, writing the same address as the
 * heads do. CSS shows it only while the list is cards.
 */
export const compactSort = (h: H, model: Model, route: DownloadsRoute) => {
  const { sort, dir } = sortOf(route.search);
  return h.div.class("compact-sort").children(
    menu(h, {
      id: SORT_MENU,
      open: model.menuFor === SORT_MENU,
      onToggle: (open) => DownloadsMessage.ToggledMenu({ id: SORT_MENU, open }),
      trigger: {
        kind: "icon-text",
        label: `Sort: ${SORT_LABEL[sort]}`,
        icon: dir === "asc" ? "sortAscending" : "sortDescending",
      },
      items: [
        ...sortKeysOf(route.search.view).map((key) => ({
          label: SORT_LABEL[key],
          checked: key === sort,
          onClick: DownloadsMessage.ChoseSort({
            key,
            dir: key === sort ? dir : FIRST_DIRECTION[key],
          }),
        })),
        // The queue has one order only.
        ...(sort === "queue" ? [] : SortDirection.literals).map((each, index) => ({
          label: each === "asc" ? "Ascending" : "Descending",
          checked: each === dir,
          separated: index === 0,
          onClick: DownloadsMessage.ChoseSort({ key: sort, dir: each }),
        })),
      ],
    }),
  );
};
