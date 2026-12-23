/** The downloads page's Commands: the server calls, the clipboard and the long-press timer. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Clipboard } from "../shared/CopyButton.ts";
import { Action, DownloadsMessage } from "./components/model.ts";
import { ListKeys } from "../keys/queries/ListKeys.ts";
import { ListJobs } from "./queries/ListJobs.ts";
import { JobsApi } from "./services/JobsApi.ts";

/** Pauses, resumes or cancels a job. The list refetches after it. */
export class ControlJob extends Command.Service<ControlJob>()("downloads/ControlJob", {
  args: { id: Schema.String, action: Action, batch: Schema.NullOr(Schema.Finite) },
  group: ["id"],
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, action, batch }) =>
        api.control(id, action).pipe(
          Effect.match({
            onSuccess: () => DownloadsMessage.SucceededControlJob({ id, batch }),
            onFailure: ({ status, reason }) =>
              DownloadsMessage.FailedControlJob({ id, batch, status, reason }),
          }),
        );
    }),
  );
}

/**
 * Asks the server for the list now, without waiting for the next poll, and for
 * the keys too: a job added by a key made after they were loaded (in another tab
 * or from the command line) would otherwise read as from a deleted key.
 */
export class RefreshJobs extends Command.Service<RefreshJobs>()("downloads/RefreshJobs", {
  invalidates: () => [ListJobs, ListKeys],
}) {
  /** Nothing to run: the invalidation is the work. */
  static readonly layer = this.toLayer(() => Effect.void);
}

/** How long a card is held before it counts as a long press. */
export const HOLD = "500 millis";

/** Waits out a press; its result says the card was held, which `update` checks against the press. */
export class HoldTimer extends Command.Service<HoldTimer>()("downloads/HoldTimer", {
  args: { token: Schema.Finite },
  success: DownloadsMessage,
}) {
  /** A sleep on the runtime's clock. */
  static readonly layer = this.toLayer(({ token }) =>
    Effect.sleep(HOLD).pipe(Effect.as(DownloadsMessage.HeldCard({ token }))),
  );
}

/** Copies a job's address. */
export class CopyLink extends Command.Service<CopyLink>()("downloads/CopyLink", {
  args: { url: Schema.String, name: Schema.String },
  success: DownloadsMessage,
}) {
  /** Runs through the {@link Clipboard} the entry module provides. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const clipboard = yield* Clipboard;
      return ({ url, name }) =>
        clipboard.write(url).pipe(
          Effect.match({
            onSuccess: () => DownloadsMessage.CopiedLink({ name }),
            onFailure: () => DownloadsMessage.FailedCopyLink(),
          }),
        );
    }),
  );
}
