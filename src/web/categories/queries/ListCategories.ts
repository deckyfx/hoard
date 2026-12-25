import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Category } from "../../../domain/Category.ts";
import { CategoriesApi } from "../services/CategoriesApi.ts";

/**
 * The server's categories, `other` last. The sidebar, the downloads list, the
 * add dialog and the Categories page read them.
 */
export class ListCategories extends Query.Service<ListCategories>()("categories/ListCategories", {
  args: {},
  success: Schema.Array(Category),
  error: ApiError,
  staleTime: "30 seconds",
}) {
  /** Runs the query through {@link CategoriesApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* CategoriesApi;
      return () => api.list;
    }),
  );
}

/** The categories as last read, or `null` before that. */
export const categoriesOf = (
  result: AsyncResult.AsyncResult<ReadonlyArray<Category>, unknown>,
): ReadonlyArray<Category> | null => Option.getOrNull(AsyncResult.value(result));
