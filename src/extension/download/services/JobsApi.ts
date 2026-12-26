import { Context, Effect, Layer, Option, Predicate, Stream } from "effect";

import type { ApiClient } from "../../../client/ApiClient.ts";
import { ApiError } from "../../../domain/ApiError.ts";
import type { Category } from "../../../domain/Category.ts";
import { type CreateJob, type Job, type RemovedJob, wireMedia } from "../../../domain/Job.ts";
import type { Resolved, ResolveRequest } from "../../../domain/Resolve.ts";
import { SettingsStore } from "../../shared/Browser.ts";
import { HoardClient, request } from "../../shared/HoardClient.ts";

/** How long the live stream may take to send the job before it counts as broken. */
export const FIRST_EVENT_TIMEOUT = "5 seconds";

/** A change of state the user can ask for. Removing is {@link JobsApi} `remove`. */
export type JobAction = "pause" | "resume";

/** The server's job routes, using the saved address and key. */
export class JobsApi extends Context.Service<
  JobsApi,
  {
    get(id: string): Effect.Effect<Job, ApiError>;
    create(input: CreateJob): Effect.Effect<Job, ApiError>;
    /** Looks a page up: what it is, and what can be taken from it. Adds no job. */
    resolve(input: ResolveRequest): Effect.Effect<Resolved, ApiError>;
    /** What a download can be put in, `other` last. */
    readonly categories: Effect.Effect<ReadonlyArray<Category>, ApiError>;
    /** The hosts the server's plugins find media on. */
    readonly pluginSites: Effect.Effect<ReadonlyArray<string>, ApiError>;
    control(id: string, action: JobAction): Effect.Effect<Job, ApiError>;
    /**
     * Removes the job: an unfinished one is stopped and its partial files are
     * deleted. A finished one keeps its file (this window never deletes one).
     */
    remove(id: string): Effect.Effect<RemovedJob, ApiError>;
    /** The job now, then every change, as server-sent events. */
    events(id: string): Stream.Stream<Job, ApiError>;
  }
>()("extension/JobsApi") {
  /** Implementation over Eden. Settings are read for every call. */
  static readonly layer = Layer.effect(
    JobsApi,
    Effect.gen(function* () {
      const settings = yield* SettingsStore;
      const clients = yield* HoardClient;

      const connect: Effect.Effect<ApiClient["Service"], ApiError> = settings.load.pipe(
        Effect.mapError(({ reason }) => new ApiError({ status: 0, reason })),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ApiError({
                  status: 401,
                  reason: "Set the server address and API key in the settings first",
                }),
              ),
            onSome: (saved) => Effect.succeed(clients.connect(saved)),
          }),
        ),
      );

      const events = (id: string) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const client = yield* connect;
            // Aborting the request is the only way to stop a read in flight.
            const controller = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (controller) => Effect.sync(() => controller.abort()),
            );
            const open = Effect.gen(function* () {
              const data = yield* request(() =>
                client.api.jobs({ id }).events.get({ fetch: { signal: controller.signal } }),
              );
              // A stream that ends before its first event arrives as an empty body.
              if (!Predicate.hasProperty(data, Symbol.asyncIterator)) {
                return yield* new ApiError({ status: 0, reason: "The live connection closed" });
              }
              const iterator = data[Symbol.asyncIterator]();
              const read = Effect.tryPromise({
                try: (signal) => {
                  signal.addEventListener("abort", () => controller.abort(), { once: true });
                  return iterator.next();
                },
                catch: () => new ApiError({ status: 0, reason: "The live connection broke" }),
              });
              return { read, first: yield* read };
            });
            const { read, first } = yield* open.pipe(
              Effect.timeoutOrElse({
                duration: FIRST_EVENT_TIMEOUT,
                orElse: () =>
                  Effect.fail(
                    new ApiError({
                      status: 0,
                      reason: "No live events arrived; a proxy may be buffering them",
                    }),
                  ),
              }),
            );
            return Stream.succeed(first).pipe(
              Stream.concat(Stream.fromEffectRepeat(read)),
              Stream.takeWhile((result) => result.done !== true),
              Stream.map((result) => result.value.data),
            );
          }),
        );

      return {
        get: (id) =>
          Effect.flatMap(connect, (client) => request(() => client.api.jobs({ id }).get())),
        create: ({ media, cookies, ...input }) =>
          Effect.flatMap(connect, (client) =>
            request(() =>
              client.api.jobs.post({
                ...input,
                ...(media === undefined ? {} : { media: wireMedia(media) }),
                cookies: [...cookies],
              }),
            ),
          ),
        resolve: ({ cookies, ...input }) =>
          Effect.flatMap(connect, (client) =>
            request(() => client.api.jobs.resolve.post({ ...input, cookies: [...cookies] })),
          ),
        categories: Effect.flatMap(connect, (client) => request(() => client.api.categories.get())),
        pluginSites: Effect.flatMap(connect, (client) =>
          request(() => client.api.plugins.sites.get()),
        ).pipe(Effect.map(({ match }) => match)),
        control: (id, action) =>
          Effect.flatMap(connect, (client) =>
            request(() => client.api.jobs({ id })[action].post()),
          ),
        remove: (id) =>
          Effect.flatMap(connect, (client) => request(() => client.api.jobs({ id }).delete())),
        events,
      };
    }),
  );
}
