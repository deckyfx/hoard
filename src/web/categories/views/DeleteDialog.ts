/** The question before a category is deleted, with what happens to its downloads. */
import type { Category } from "../../../domain/Category.ts";
import { confirmDialog } from "../../../ui/Dialog.ts";
import { plural } from "../../downloads/list.ts";
import { CategoriesMessage, type H } from "../components/model.ts";

/** What is left of a category's downloads once it is gone. */
export const afterDelete = (downloads: number): string =>
  downloads === 0
    ? "New files of its kinds go to Other."
    : `Its ${plural(downloads, "download")} ${
        downloads === 1 ? "moves" : "move"
      } to Other in the list. Files stay in the folder they are in. New files of its kinds go to Other.`;

/** The dialog; it stays in the page, closed, while no category waits for a yes. */
export const deleteDialog = (h: H, category: Category | null, downloads: number) =>
  confirmDialog(h, {
    titleId: h.id("delete-title"),
    title: category === null ? "Delete category?" : `Delete ${category.name}?`,
    open: category !== null,
    confirm: {
      label: "Delete category",
      icon: "remove",
      onClick: CategoriesMessage.ConfirmedDelete(),
    },
    keep: "Keep category",
    onClose: CategoriesMessage.ClosedDeleteDialog(),
    body: [h.p.key("text").class("mt-2 text-sm").children(afterDelete(downloads))],
  });
