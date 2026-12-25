import { Effect } from "effect";
import { t } from "elysia";

import { CATEGORY_ICONS, CATEGORY_LIMITS } from "../../domain/Category.ts";
import { Categories } from "../ports/Categories.ts";
import type { Access } from "./access.ts";

/** What a category holds. Only the outer bounds: `categoryProblem` says what is wrong inside them. */
const fieldsBody = t.Object({
  name: t.String({ maxLength: 200 }),
  icon: t.UnionEnum(CATEGORY_ICONS),
  extensions: t.Array(t.String({ maxLength: 64 }), { maxItems: CATEGORY_LIMITS.extensions * 2 }),
  /** One folder name inside the download folder; empty for that folder itself. */
  folder: t.String({ maxLength: 1000 }),
});

/**
 * `GET /api/categories` answers all of them, `other` last, to any caller: a
 * client that adds downloads offers them.
 */
export const categoryListRoute = (access: Access) =>
  access.guarded().get("/categories", async ({ request, set, status }) => {
    const result = await access.authorize({ request, set }, "caller", () =>
      Categories.use((categories) => categories.list),
    );
    return result.ok ? result.value : status(result.code, result.body);
  });

/**
 * Changing the categories, for the admin session only; a key gets 401 before
 * its body is read.
 *
 * - `POST /api/categories`: makes one; 409 `CategoryRefused` says why it can't be
 * - `PUT /api/categories/:id`: replaces what one holds; 404 `CategoryNotFound`
 * - `DELETE /api/categories/:id`: deletes one that is not built in; its downloads
 *   move to `other`, and no file moves
 */
export const categoryRoutes = (access: Access) =>
  access
    .guarded("admin")
    .post(
      "/categories",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Categories.use((categories) => categories.create(body)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: fieldsBody },
    )
    .put(
      "/categories/:id",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Categories.use((categories) => categories.update(params.id, body)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: fieldsBody },
    )
    .delete("/categories/:id", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Categories.use((categories) => categories.remove(params.id)).pipe(
          Effect.as({ removed: true } as const),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
