import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { matchesHost } from "../../../domain/Plugin.ts";
import { BrowserError, HostAccess, PendingDownloads, SettingsStore } from "../../shared/Browser.ts";
import { PendingDownload } from "../../shared/Settings.ts";
import { ALL_SITES, cleanText, suggestFileName } from "../../shared/url.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** What the confirm step needs to know before the user confirms. */
export const Handoff = Schema.Struct({
  /** `null` when the download was already sent, or the browser restarted. */
  pending: Schema.NullOr(PendingDownload),
  suggestedName: Schema.String,
  /** Whether a server and key are saved. */
  configured: Schema.Boolean,
  /** Whether "Send cookies" is on, which lets cookies of any site be read. */
  cookieAccess: Schema.Boolean,
});

/** Decoded form of {@link Handoff}. */
export type Handoff = typeof Handoff.Type;

/**
 * A page with a player one of the server's plugins is for becomes that
 * player: a stream named after the page, which refers to it as its embedder.
 * Only the browser can find the player, as many such pages turn others away.
 *
 * @param match - The hosts the plugins are for.
 */
export const playerIn = (
  { frames = [], ...page }: PendingDownload,
  match: ReadonlyArray<string>,
): PendingDownload => {
  const player = [page.url, ...frames].find(
    // The page itself needs no swap: the server's plugin is asked about it as it is.
    (url) => url !== page.pageUrl && matchesHost(match, new URL(url).hostname),
  );
  if (player === undefined) return page;
  return {
    ...page,
    kind: "stream",
    url: player,
    frameUrl: null,
    // Another frame's partition is not this one's.
    partitionKey: player === page.url ? page.partitionKey : null,
  };
};

/** The download waiting under an id. */
export class GetHandoff extends Query.Service<GetHandoff>()("extension/GetHandoff", {
  args: { id: Schema.String },
  success: Handoff,
  error: BrowserError,
  // Coming back from the settings must show what changed there.
  staleTime: "0 seconds",
}) {
  /** Reads session storage, settings and permissions. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const settings = yield* SettingsStore;
      const access = yield* HostAccess;
      const api = yield* JobsApi;
      return ({ id }) =>
        Effect.gen(function* () {
          const saved = yield* settings.load;
          let pending = Option.getOrNull(yield* downloads.get(id));
          if (pending?.kind === "page" && pending.frames !== undefined && Option.isSome(saved)) {
            // Without an answer the page is sent as it is; an older server knows no plugins.
            const match = yield* api.pluginSites.pipe(
              Effect.timeout("5 seconds"),
              Effect.orElseSucceed(() => []),
            );
            pending = playerIn(pending, match);
            // Stored, so the lookup and the job are for what this window shows.
            yield* downloads.set(id, pending);
          }
          return {
            pending,
            suggestedName:
              pending === null
                ? ""
                : pending.kind === "stream" || pending.caught === true
                  ? cleanText(pending.title ?? "")
                      .replace(/[/\\]/g, "_")
                      .trim()
                  : suggestFileName(pending.url),
            configured: Option.isSome(saved),
            // The saved choice and Chrome's grant must both allow it.
            cookieAccess:
              pending !== null &&
              Option.exists(saved, (found) => found.cookies) &&
              (yield* access.has(ALL_SITES)),
          };
        });
    }),
  );
}
