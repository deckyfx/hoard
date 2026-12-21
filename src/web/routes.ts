import { Route } from "effect/ui";

/**
 * The dashboard's pages. The server answers every path outside `/api` with
 * the page, so these are plain paths. The extension links to `/keys`.
 */
export const AppRoute = Route.union({
  Downloads: Route.make("/"),
  Keys: Route.make("/keys"),
  Setup: Route.make("/setup"),
  NotFound: Route.make("/*"),
});

/** Decoded form of {@link AppRoute}. */
export type AppRoute = typeof AppRoute.Type;

/** The path of the API keys page, for links from elsewhere. */
export const KEYS_PATH = "/keys";
