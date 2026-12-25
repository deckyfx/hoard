/** The Categories page's Commands: saving and deleting one. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { CategoryIcon } from "../../domain/Category.ts";
import { ListJobs } from "../downloads/queries/ListJobs.ts";
import { CategoriesMessage } from "./components/model.ts";
import { ListCategories } from "./queries/ListCategories.ts";
import { CategoriesApi } from "./services/CategoriesApi.ts";

/** Makes a category, or changes one. Every view of them refetches after it. */
export class SaveCategory extends Command.Service<SaveCategory>()("categories/SaveCategory", {
  args: {
    /** `null` for a new one. */
    id: Schema.NullOr(Schema.String),
    name: Schema.String,
    icon: CategoryIcon,
    extensions: Schema.Array(Schema.String),
    folder: Schema.String,
  },
  success: CategoriesMessage,
  invalidates: () => [ListCategories],
}) {
  /** Runs through {@link CategoriesApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* CategoriesApi;
      return ({ id, ...fields }) =>
        api.save(id, fields).pipe(
          Effect.match({
            onSuccess: ({ name }) =>
              CategoriesMessage.SucceededSaveCategory({ name, created: id === null }),
            onFailure: ({ status, reason }) =>
              CategoriesMessage.FailedSaveCategory({ status, reason }),
          }),
        );
    }),
  );
}

/** Deletes a category. The downloads refetch too: those it had are in Other now. */
export class DeleteCategory extends Command.Service<DeleteCategory>()("categories/DeleteCategory", {
  args: { id: Schema.String, name: Schema.String },
  success: CategoriesMessage,
  invalidates: () => [ListCategories, ListJobs],
}) {
  /** Runs through {@link CategoriesApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* CategoriesApi;
      return ({ id, name }) =>
        api.remove(id).pipe(
          Effect.match({
            onSuccess: () => CategoriesMessage.SucceededDeleteCategory({ name }),
            onFailure: ({ status, reason }) =>
              CategoriesMessage.FailedDeleteCategory({ status, reason }),
          }),
        );
    }),
  );
}
