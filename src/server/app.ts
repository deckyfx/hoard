import { Elysia } from "elysia";

import type { Health } from "../domain/Health.ts";
import page from "../web/index.html";
import type { LoginLimiter } from "./auth/limits.ts";
import { type ApiRuntime, makeAccess, type RouteOptions } from "./routes/access.ts";
import { accountRoutes, sessionRoutes } from "./routes/auth.ts";
import { jobRoutes } from "./routes/jobs.ts";

/** Settings of the app; tests shorten the timings. */
export interface AppOptions extends RouteOptions {
  readonly loginLimiter?: LoginLimiter;
}

/** Builds the HTTP app without listening, so tests can call it in memory. */
export const createApp = (runtime: ApiRuntime, { loginLimiter, ...options }: AppOptions = {}) => {
  const access = makeAccess(runtime, options);
  return (
    new Elysia()
      .get("/api/health", (): Health => ({ status: "ok", name: "hoard" }))
      .use(sessionRoutes(access, loginLimiter))
      .use(accountRoutes(access))
      .use(jobRoutes(access))
      // Unknown API paths must not fall through to the web page.
      .get("/api/*", ({ status }) => status(404, { error: "Not found" }))
      .get("/", page)
      .get("/*", page)
  );
};

/** The server's route types, consumed by Eden Treaty. */
export type App = ReturnType<typeof createApp>;
