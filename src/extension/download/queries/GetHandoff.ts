import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { BrowserError, HostAccess, PendingDownloads, SettingsStore } from "../../shared/Browser.ts";
import { PendingDownload } from "../../shared/Settings.ts";
import { ALL_SITES, cleanText, suggestFileName } from "../../shared/url.ts";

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
      return ({ id }) =>
        Effect.gen(function* () {
          const pending = Option.getOrNull(yield* downloads.get(id));
          const saved = yield* settings.load;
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
