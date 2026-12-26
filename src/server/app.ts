import { Elysia } from "elysia";

import type { Health } from "../domain/Health.ts";
import page from "../web/index.html";
import type { LoginLimiter } from "./auth/limits.ts";
import type { SetupKey } from "./auth/setup-key.ts";
import { type ApiRuntime, makeAccess, type RouteOptions } from "./routes/access.ts";
import { accountRoutes, sessionRoutes } from "./routes/auth.ts";
import { captureReadRoute, captureRoutes } from "./routes/capture.ts";
import { categoryListRoute, categoryRoutes } from "./routes/categories.ts";
import { jobRoutes } from "./routes/jobs.ts";
import { pluginRoutes, pluginSitesRoute } from "./routes/plugins.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { toolRoutes } from "./routes/tools.ts";
import { VERSION } from "./version.ts";

/** Settings of the app; tests shorten the timings. */
export interface AppOptions extends RouteOptions {
  readonly loginLimiter?: LoginLimiter;
  /** The cap on password hashes for setups that presented the right key; apart from the login cap. */
  readonly setupChecks?: LoginLimiter;
  /** The key that guards `POST /api/setup`; without one, no key ever matches. */
  readonly setupKey?: SetupKey;
}

/** Builds the HTTP app without listening, so tests can call it in memory. */
export const createApp = (
  runtime: ApiRuntime,
  { loginLimiter, setupChecks, setupKey, ...options }: AppOptions = {},
) => {
  const access = makeAccess(runtime, options);
  return (
    new Elysia()
      .get("/api/health", (): Health => ({ status: "ok", name: "hoard", version: VERSION }))
      .use(sessionRoutes(access, loginLimiter, setupKey, setupChecks))
      .use(accountRoutes(access))
      .use(jobRoutes(access))
      .use(categoryListRoute(access))
      .use(captureReadRoute(access))
      .use(captureRoutes(access))
      .use(categoryRoutes(access))
      .use(settingsRoutes(access))
      .use(toolRoutes(access))
      .use(pluginSitesRoute(access))
      .use(pluginRoutes(access))
      // Unknown API paths must not fall through to the web page.
      .get("/api/*", ({ status }) => status(404, { error: "Not found" }))
      .get("/", page)
      .get("/*", page)
  );
};

/** The server's route types, consumed by Eden Treaty. */
export type App = ReturnType<typeof createApp>;
