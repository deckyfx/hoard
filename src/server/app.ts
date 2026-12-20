import { Elysia } from "elysia";

import type { Health } from "../domain/Health.ts";
import page from "../web/index.html";
import { type ApiRuntime, jobRoutes, type RouteOptions } from "./routes/jobs.ts";

/** Builds the HTTP app without listening, so tests can call it in memory. */
export const createApp = (runtime: ApiRuntime, options?: RouteOptions) =>
  new Elysia()
    .get("/api/health", (): Health => ({ status: "ok", name: "hoard" }))
    .use(jobRoutes(runtime, options))
    // Unknown API paths must not fall through to the web page.
    .get("/api/*", ({ status }) => status(404, { error: "Not found" }))
    .get("/", page)
    .get("/*", page);

/** The server's route types, consumed by Eden Treaty. */
export type App = ReturnType<typeof createApp>;
