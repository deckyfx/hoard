/** The table of categories, in the downloads table's style; stacked rows when narrow. */
import { type Category, OTHER } from "../../../domain/Category.ts";
import { CATEGORY_LOOK } from "../../../ui/categoryLook.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { HINT } from "../../../ui/tokens.ts";
import { CategoriesMessage, type H } from "../components/model.ts";

/** One category's row, keyed by its id. */
const categoryRow = (h: H, category: Category) => {
  const look = CATEGORY_LOOK[category.icon];
  return h.tr.key(category.id).children(
    h.td.class("c-tile").children(
      h.span
        .class(`file-tile ring-1 ring-inset ${look.tint}`)
        .attr("aria-hidden", "true")
        .children(icon(h, look.icon, { size: "size-4.5" })),
    ),
    h.th.class("c-name text-[0.9375rem] font-medium").attr("scope", "row").children(category.name),
    h.td
      .class("c-extensions")
      .attr("data-label", "Extensions")
      .children(
        category.extensions.length > 0
          ? h.span.class("font-mono text-[0.8125rem]").children(category.extensions.join(", "))
          : h.span
              .class(HINT)
              .children(category.id === OTHER ? "Whatever no other category takes" : "None"),
      ),
    h.td
      .class("c-folder")
      .attr("data-label", "Folder")
      .children(
        category.folder === ""
          ? h.span.class(HINT).children("The download folder itself")
          : category.folder,
      ),
    h.td.class("c-actions").children(
      h.div.class("flex justify-end gap-0.5").children(
        button(h, {
          kind: "icon",
          ghost: true,
          key: `edit:${category.id}`,
          label: `Edit ${category.name}`,
          icon: "edit",
          attrs: { "aria-haspopup": "dialog" },
          onClick: CategoriesMessage.ClickedEdit({ id: category.id }),
        }),
        // A built-in one can be changed, not deleted.
        category.builtIn
          ? null
          : button(h, {
              kind: "icon",
              ghost: true,
              key: `delete:${category.id}`,
              label: `Delete ${category.name}`,
              icon: "remove",
              tone: "danger",
              attrs: { "aria-haspopup": "dialog" },
              onClick: CategoriesMessage.ClickedDelete({ id: category.id }),
            }),
      ),
    ),
  );
};

/** The table. */
export const categoryTable = (h: H, categories: ReadonlyArray<Category>) =>
  h.table
    .class("data-table categories")
    .children(
      h.caption.class("sr-only").children("Categories"),
      h.thead.children(
        h.tr.children(
          h.th
            .class("c-tile")
            .attr("scope", "col")
            .children(h.span.class("sr-only").children("Picture")),
          h.th.class("c-name").attr("scope", "col").children("Name"),
          h.th.class("c-extensions").attr("scope", "col").children("Extensions"),
          h.th.class("c-folder").attr("scope", "col").children("Folder"),
          h.th
            .class("c-actions")
            .attr("scope", "col")
            .children(h.span.class("sr-only").children("Actions")),
        ),
      ),
      h.tbody.children(categories.map((category) => categoryRow(h, category))),
    );
