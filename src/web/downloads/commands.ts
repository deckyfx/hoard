/** The downloads page's Commands: the server calls, the clipboard and the long-press timer. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Clipboard } from "../shared/CopyButton.ts";
import { makeTurns } from "../shared/turns.ts";
import { ListKeys } from "../keys/queries/ListKeys.ts";
import type { ApiError } from "../../domain/ApiError.ts";
import type { Job } from "../../domain/Job.ts";
import { placesAfterMove, queueOf } from "../../domain/queue.ts";
import { type Batch, DownloadsMessage, RunAction } from "./components/model.ts";
import { ListJobs } from "./queries/ListJobs.ts";
import { JobsApi } from "./services/JobsApi.ts";

/** Pauses or resumes a job. The list refetches after it. */
export class ControlJob extends Command.Service<ControlJob>()("downloads/ControlJob", {
  args: { id: Schema.String, action: RunAction, batch: Schema.NullOr(Schema.Finite) },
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

/** What to say once the job `id` moved, with its place among `jobs` while it waits. */
const movedText = (jobs: ReadonlyArray<Job>, id: string, name: string): string => {
  const waiting = queueOf(jobs);
  const at = waiting.findIndex((job) => job.id === id);
  return at === -1
    ? `Moved ${name} in the queue.`
    : `Moved ${name} to number ${at + 1} of ${waiting.length} in the queue.`;
};

/**
 * Makes `move`, then says where the job stands now, not where it was sent: jobs may have started
 * meanwhile. The move is done by then, so a `list` not read in time only leaves the number out.
 */
export const moveAndTell = (
  move: Effect.Effect<Job, ApiError>,
  list: Effect.Effect<ReadonlyArray<Job>, ApiError>,
  { id, name }: { readonly id: string; readonly name: string },
): Effect.Effect<string, ApiError> =>
  move.pipe(
    Effect.andThen(
      list.pipe(
        Effect.timeout("3 seconds"),
        Effect.orElseSucceed(() => []),
      ),
    ),
    Effect.map((jobs) => movedText(jobs, id, name)),
  );

/**
 * Moves a waiting job in the queue. The list shows it moved at once; moves run
 * one after the other, so the last one made is the one that stays, and one made
 * is sent even if the page is left.
 */
export class MoveJob extends Command.Service<MoveJob>()("downloads/MoveJob", {
  args: {
    id: Schema.String,
    /** The job to go before, or `null` for the end of the queue. */
    before: Schema.NullOr(Schema.String),
    /** What to call it once it moved. */
    name: Schema.String,
  },
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
  optimistic: ({ id, before }) => [
    ListJobs.patch({}, (jobs) => {
      const target = jobs.find((job) => job.id === before) ?? null;
      const places = new Map(
        placesAfterMove(jobs, id, target).map((place) => [place.id, place.queuePosition]),
      );
      return jobs.map((job) => {
        const queuePosition = places.get(job.id);
        return queuePosition === undefined ? job : { ...job, queuePosition };
      });
    }),
  ],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      const inTurn = yield* makeTurns;
      return ({ id, before, name }) =>
        // Only the move takes a turn and its time limit; the list is read after it.
        moveAndTell(inTurn(api.move(id, before)), api.list, { id, name }).pipe(
          Effect.match({
            onSuccess: (announcement) => DownloadsMessage.SucceededMoveJob({ announcement }),
            onFailure: ({ status, reason }) =>
              DownloadsMessage.FailedControlJob({ id, batch: null, status, reason }),
          }),
        );
    }),
  );
}

/** What to say once a job is in another category, and where its file went if that changed. */
const categorizedText = (job: Job, before: string, name: string, category: string): string => {
  const said = `Put ${name} in ${category}.`;
  if (job.state !== "done" || job.folder === before) return said;
  return `${said} Its file is in ${job.folder === "" ? "the download folder" : `the folder ${job.folder}`} now.`;
};

/** Puts a job in another category. A finished one's file goes along. The list refetches after it. */
export class SetCategory extends Command.Service<SetCategory>()("downloads/SetCategory", {
  args: {
    id: Schema.String,
    /** What to call the job. */
    name: Schema.String,
    /** The folder its file is in now. */
    folder: Schema.String,
    category: Schema.String,
    /** What to call the category. */
    categoryName: Schema.String,
  },
  group: ["id"],
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, name, folder, category, categoryName }) =>
        api.setCategory(id, category).pipe(
          Effect.match({
            onSuccess: (job) =>
              DownloadsMessage.SucceededSetCategory({
                announcement: categorizedText(job, folder, name, categoryName),
              }),
            onFailure: ({ status, reason }) =>
              DownloadsMessage.FailedControlJob({ id, batch: null, status, reason }),
          }),
        );
    }),
  );
}

/**
 * Removes a job: an unfinished one is stopped and its partial files deleted; a
 * finished one keeps its file unless `deleteFile`. The answer says what
 * happened to the file. The list refetches after it.
 */
export class RemoveJob extends Command.Service<RemoveJob>()("downloads/RemoveJob", {
  args: {
    id: Schema.String,
    name: Schema.String,
    deleteFile: Schema.Boolean,
    batch: Schema.NullOr(Schema.Finite),
  },
  group: ["id"],
  success: DownloadsMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, name, deleteFile, batch }) =>
        api.remove(id, deleteFile).pipe(
          Effect.match({
            onSuccess: ({ file }) => DownloadsMessage.SucceededRemoveJob({ id, name, batch, file }),
            onFailure: ({ status, reason }) =>
              DownloadsMessage.FailedControlJob({ id, batch, status, reason }),
          }),
        );
    }),
  );
}

/**
 * One request per target of a batch, each carrying the batch's id. A removal
 * deletes a target's file only if the batch names it in `deleteFileIds`.
 */
export const batchRequests = (batch: typeof Batch.Type) => {
  const action = batch.action;
  return action === "remove"
    ? batch.targets.map((target) =>
        RemoveJob.make({
          id: target.id,
          name: target.name,
          deleteFile: batch.deleteFileIds.includes(target.id),
          batch: batch.id,
        }),
      )
    : batch.targets.map((target) => ControlJob.make({ id: target.id, action, batch: batch.id }));
};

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
