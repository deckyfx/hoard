import { Context, type Effect } from "effect";

import type {
  Category,
  CategoryFields,
  CategoryNotFound,
  CategoryRefused,
} from "../../domain/Category.ts";

/** The categories downloads are sorted into, kept in storage. Storage failures are defects. */
export class Categories extends Context.Service<
  Categories,
  {
    /** The built-in ones first, then the others as they were made; `other` is the last. */
    readonly list: Effect.Effect<ReadonlyArray<Category>>;
    create(fields: CategoryFields): Effect.Effect<Category, CategoryRefused>;
    /** Replaces what a category holds. Downloads keep their category, and files stay where they are. */
    update(
      id: string,
      fields: CategoryFields,
    ): Effect.Effect<Category, CategoryNotFound | CategoryRefused>;
    /** Deletes one that is not built in. Its downloads move to `other`; files stay where they are. */
    remove(id: string): Effect.Effect<void, CategoryNotFound | CategoryRefused>;
  }
>()("hoard/Categories") {}
