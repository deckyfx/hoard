import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { Resolved } from "../../../domain/Resolve.ts";
import {
  CookieJar,
  ExtensionPage,
  HostAccess,
  PendingDownloads,
  SettingsStore,
} from "../../shared/Browser.ts";
import type { PendingDownload } from "../../shared/Settings.ts";
import { ALL_SITES } from "../../shared/url.ts";
import { siteRequest } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** The page could not be looked up. `reason` is the server's, or the browser's, and safe to show. */
export class PageLookupFailed extends Schema.TaggedError<PageLookupFailed>()("PageLookupFailed", {
  reason: Schema.String,
}) {}

/**
 * The cookies that may go with a page: only with "Send cookies" on and
 * Chrome's grant for all sites, as for a download. Read at the last moment,
 * straight into the request: they never enter a Model, message or storage.
 */
export const pageCookies = Effect.fnUntraced(function* (pending: PendingDownload) {
  const settings = yield* SettingsStore;
  const access = yield* HostAccess;
  const cookies = yield* CookieJar;
  const wanted = Option.exists(yield* settings.load, (saved) => saved.cookies);
  return wanted && (yield* access.has(ALL_SITES))
    ? yield* cookies.collect(pending.url, pending.storeId, pending.partitionKey)
    : [];
});

/**
 * What the server's lookup says about the page waiting under an id. Never
 * stale by age: a lookup runs yt-dlp, so it runs once per window.
 */
export class LookupPage extends Query.Service<LookupPage>()("extension/LookupPage", {
  args: { id: Schema.String },
  success: Resolved,
  error: PageLookupFailed,
  staleTime: "Infinity",
}) {
  /** Asks the server, with what reaches the page's site. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      const page = yield* ExtensionPage;
      const downloads = yield* PendingDownloads;
      const context = yield* Effect.context<SettingsStore | HostAccess | CookieJar>();
      return ({ id }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(id);
          if (Option.isNone(pending)) {
            return yield* new PageLookupFailed({ reason: "This download was already sent" });
          }
          const cookies = yield* pageCookies(pending.value).pipe(Effect.provideContext(context));
          return yield* api.resolve(siteRequest(pending.value, cookies, page.userAgent));
        }).pipe(
          Effect.mapError((error) =>
            error._tag === "PageLookupFailed"
              ? error
              : new PageLookupFailed({ reason: error.reason }),
          ),
        );
    }),
  );
}
