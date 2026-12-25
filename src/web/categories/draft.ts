/** The Categories page's draft: opened from a category, and read back as one. Pure. */
import {
  type Category,
  type CategoryFields,
  categoryProblem,
  parseExtensions,
  tidyCategory,
} from "../../domain/Category.ts";
import type { CategoryDraft } from "./components/model.ts";

/** A new category, before anything is typed. */
export const NEW_DRAFT: CategoryDraft = {
  id: null,
  name: "",
  icon: "folder",
  extensions: "",
  folder: null,
};

/** The draft of a category that is there. */
export const draftOf = ({ id, name, icon, extensions, folder }: Category): CategoryDraft => ({
  id,
  name,
  icon,
  extensions: extensions.join(", "),
  folder,
});

/** What the draft would save. A new one's folder is named after it until one is typed. */
export const fieldsOf = (draft: CategoryDraft): CategoryFields => ({
  name: draft.name,
  icon: draft.icon,
  extensions: parseExtensions(draft.extensions),
  folder: draft.folder ?? draft.name,
});

/** What is wrong with the draft, by the server's own rules; `null` when it can be saved. */
export const problemOf = (draft: CategoryDraft, categories: ReadonlyArray<Category>) =>
  categoryProblem(tidyCategory(fieldsOf(draft)), draft.id, categories);
