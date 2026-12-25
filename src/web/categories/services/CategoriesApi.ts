import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { Category, CategoryFields } from "../../../domain/Category.ts";
import { type Explain, request } from "../../shared/request.ts";

/** What a refused change means: the server's words for what is wrong. */
const explain: Explain = ({ status, detail }) => {
  if (status === 409 && detail !== null) return `${detail}.`;
  if (status === 404) return "That category is deleted already. The list shows the categories now.";
  return null;
};

/** The server's category routes, for the signed-in admin. */
export class CategoriesApi extends Context.Service<
  CategoriesApi,
  {
    /** The built-in ones first, `other` last. */
    readonly list: Effect.Effect<ReadonlyArray<Category>, ApiError>;
    /** Makes one, or changes the one with `id`. */
    save(id: string | null, fields: CategoryFields): Effect.Effect<Category, ApiError>;
    /** Deletes one; its downloads move to `other`, and no file moves. */
    remove(id: string): Effect.Effect<void, ApiError>;
  }
>()("hoard/web/CategoriesApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    CategoriesApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.categories.get()),
        save: (id, { extensions, ...fields }) => {
          const body = { ...fields, extensions: [...extensions] };
          return id === null
            ? request(() => client.api.categories.post(body), explain)
            : request(() => client.api.categories({ id }).put(body), explain);
        },
        remove: (id) =>
          Effect.asVoid(request(() => client.api.categories({ id }).delete(), explain)),
      };
    }),
  );
}
