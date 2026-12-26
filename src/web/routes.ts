import { Effect, Schema } from "effect";
import { Route } from "effect/ui";

import { DownloadsView } from "./downloads/list.ts";
import { SortDirection, SortKey } from "./downloads/sort.ts";

/**
 * The dashboard's pages. The server answers every path outside `/api` with
 * the page, so these are plain paths. The extension links to `/keys`.
 *
 * The downloads page keeps its view, its category and its sort in the address, so a link
 * or a reload shows the same list. What is usual the address leaves out: `/`
 * is every download, newest first, and `/?view=unfinished` the queue in order.
 *
 * `/settings` lists the settings pages. `/settings/speed-limit` is an old
 * address: the app replaces it with the Speed & queue page, so links keep working.
 */
export const AppRoute = Route.union({
  Downloads: Route.make("/", {
    search: {
      view: DownloadsView.pipe(Schema.withDecodingDefaultKey(Effect.succeed("all" as const))),
      /** The id of the category shown; every one when left out. */
      category: Schema.optionalKey(Schema.String),
      sort: Schema.optionalKey(SortKey),
      dir: SortDirection.pipe(Schema.withDecodingDefaultKey(Effect.succeed("desc" as const))),
    },
  }),
  Keys: Route.make("/keys"),
  Settings: Route.make("/settings"),
  Speed: Route.make("/settings/speed"),
  SpeedLimit: Route.make("/settings/speed-limit"),
  Categories: Route.make("/settings/categories"),
  Capture: Route.make("/settings/capture"),
  Tools: Route.make("/settings/tools"),
  Plugins: Route.make("/settings/plugins"),
  PluginMarket: Route.make("/settings/plugins/market"),
  About: Route.make("/settings/about"),
  Setup: Route.make("/setup"),
  NotFound: Route.make("/*"),
});

/** Decoded form of {@link AppRoute}. */
export type AppRoute = typeof AppRoute.Type;

/** The downloads page's route alone, for its props. */
export const DownloadsRoute = AppRoute.subset(["Downloads"]);

/** Decoded form of {@link DownloadsRoute}. */
export type DownloadsRoute = typeof DownloadsRoute.Type;

/** The path of the API keys page, for links from elsewhere. */
export const KEYS_PATH = "/keys";
