import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { ToolList } from "../../../domain/Tools.ts";
import { request } from "../../shared/request.ts";

/** The server's tools routes, for the signed-in admin. */
export class ToolsApi extends Context.Service<
  ToolsApi,
  {
    /** The programs Hoard runs, as the server read them at start. */
    readonly list: Effect.Effect<ToolList, ApiError>;
  }
>()("hoard/web/ToolsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    ToolsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return { list: request(() => client.api.tools.get()) };
    }),
  );
}
