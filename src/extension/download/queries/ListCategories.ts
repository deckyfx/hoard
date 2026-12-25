import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Category } from "../../../domain/Category.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** What a download can be put in, read once per window. */
export class ListCategories extends Query.Service<ListCategories>()("extension/ListCategories", {
  args: {},
  success: Schema.Array(Category),
  error: ApiError,
  staleTime: "Infinity",
}) {
  /** Asks the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return () => api.categories;
    }),
  );
}
