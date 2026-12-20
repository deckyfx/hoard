import type { treaty } from "@elysiajs/eden";
import { Context } from "effect";

import type { App } from "../server/app.ts";

/**
 * The Eden Treaty client for the Hoard server. Entry modules and tests provide
 * it, since only they know where the server is.
 */
export class ApiClient extends Context.Service<
  ApiClient,
  ReturnType<typeof treaty<App>>
>()("hoard/ApiClient") {}
