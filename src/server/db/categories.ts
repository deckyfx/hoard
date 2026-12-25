import { asc, eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect, Schema } from "effect";

import {
  Category,
  CATEGORY_LIMITS,
  type CategoryFields,
  CategoryNotFound,
  categoryProblem,
  CategoryRefused,
  OTHER,
  tidyCategory,
} from "../../domain/Category.ts";
import type { Categories } from "../ports/Categories.ts";
import { categories, jobs } from "./schema.ts";

/** Checks what storage holds, so a row edited by hand can't name a folder elsewhere. */
const decode = Schema.decodeUnknownSync(Category);

/** {@link Categories} on SQLite. */
export const makeCategories = (db: BunSQLiteDatabase): Categories["Service"] => {
  const list = (): ReadonlyArray<Category> => {
    const rows = db
      .select()
      .from(categories)
      .orderBy(asc(categories.seq))
      .all()
      .map((row) => decode(row));
    // What takes the rest is listed after those added since.
    return [...rows.filter(({ id }) => id !== OTHER), ...rows.filter(({ id }) => id === OTHER)];
  };

  /** The fields as they would be kept, or why they can't be. */
  const checked = (fields: CategoryFields, id: string | null, all: ReadonlyArray<Category>) => {
    const tidy = tidyCategory(fields);
    const problem = categoryProblem(tidy, id, all);
    return problem === null
      ? Effect.succeed(tidy)
      : Effect.fail(new CategoryRefused({ reason: problem.reason }));
  };

  /** The category, if there is one. */
  const find = (id: string, all: ReadonlyArray<Category>) => {
    const found = all.find((category) => category.id === id);
    return found ? Effect.succeed(found) : Effect.fail(new CategoryNotFound({ id }));
  };

  return {
    list: Effect.sync(list),

    create: (fields) =>
      Effect.gen(function* () {
        const all = list();
        if (all.length >= CATEGORY_LIMITS.count) {
          return yield* new CategoryRefused({
            reason: `There are ${CATEGORY_LIMITS.count} categories already, the most Hoard keeps`,
          });
        }
        const category = {
          id: crypto.randomUUID(),
          ...(yield* checked(fields, null, all)),
          builtIn: false,
        };
        db.insert(categories).values(category).run();
        return category;
      }),

    update: (id, fields) =>
      Effect.gen(function* () {
        const all = list();
        const found = yield* find(id, all);
        const kept = yield* checked(fields, id, all);
        db.update(categories).set(kept).where(eq(categories.id, id)).run();
        return { ...found, ...kept };
      }),

    remove: (id) =>
      Effect.gen(function* () {
        const found = yield* find(id, list());
        if (found.builtIn) {
          return yield* new CategoryRefused({ reason: `${found.name} comes with Hoard and stays` });
        }
        db.transaction((tx) => {
          tx.update(jobs).set({ category: OTHER }).where(eq(jobs.category, id)).run();
          tx.delete(categories).where(eq(categories.id, id)).run();
        });
      }),
  };
};
