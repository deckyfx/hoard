import { Context, Effect, Layer, Semaphore } from "effect";

import {
  EjsEngineUnavailable,
  type EjsSetting,
  ToolBusy,
  type ToolId,
  type ToolInfo,
  type ToolLatest,
  ToolNotUpdatable,
  TOOL_ENV_VARS,
  ToolUpdateFailed,
  ToolVersionChanged,
} from "../../domain/Tools.ts";
import { Settings } from "../ports/Settings.ts";
import { ToolPaths } from "../ports/ToolPaths.ts";
import { Tools } from "../ports/Tools.ts";
import { checkCompanions } from "./companions.ts";
import { type FoundRelease, GitHub, UpdateProblem } from "./github.ts";
import { installRelease, pruneUpdates, removeCurrent } from "./install.ts";
import { type ToolPins, toolLocation } from "./paths.ts";
import { hostArch, TOOL_SPECS, type ToolSpec } from "./specs.ts";
import {
  NOT_INSTALLED,
  probeVersion,
  type ToolLocation,
  toolInfo,
  VERSION_TIMEOUT_MS,
} from "./version.ts";

/** How long an answer from GitHub is used before it is asked again: 60 unauthenticated calls an hour. */
export const CHECK_TTL_MS = 10 * 60_000;

/** What {@link toolsLayer} needs. */
export interface ToolsOptions {
  /** The tools folder on the data volume, where updates go. */
  readonly toolsDir: string;
  /** Where a program is now; read at start and after each change. */
  readonly locate: (spec: ToolSpec) => ToolLocation;
  /** GitHub; tests point it at a loopback server. */
  readonly github?: GitHub;
  /** The programs; {@link TOOL_SPECS} unless a test gives others. */
  readonly specs?: ReadonlyArray<ToolSpec>;
  /** How long each version command may take. */
  readonly timeoutMs?: number;
  /** The clock, for `checkedAt`, `installedAt` and the cache. */
  readonly now?: () => Date;
}

/**
 * {@link ToolsOptions.locate} for the server: the variable's path, else the
 * update on the data volume when it is not older than the image's, else the
 * image's copy; see {@link toolLocation}.
 *
 * @param pins - The paths the operator set, by tool.
 * @param imageDir - The image's tools folder.
 * @param toolsDir - The tools folder on the data volume.
 */
export const locator =
  (pins: ToolPins, imageDir: string, toolsDir: string) =>
  (spec: ToolSpec): ToolLocation =>
    toolLocation(spec, pins[spec.id], imageDir, toolsDir);

/**
 * One program's entry: its version command, then, when that answered, whether
 * its companions are beside it (ffprobe beside ffmpeg). A program the image
 * does not have is not run before it is installed. Never fails.
 */
const checkWithCompanions = (
  spec: ToolSpec,
  location: ToolLocation,
  timeoutMs: number,
  latest: ToolLatest | null,
): Effect.Effect<ToolInfo> =>
  Effect.promise(async () => {
    if (!location.installed) return toolInfo(spec, location, NOT_INSTALLED, latest);
    const probe = await probeVersion(spec, location.path, timeoutMs);
    const companions =
      probe.status === "ok" ? await checkCompanions(spec, location.path, timeoutMs) : null;
    return toolInfo(spec, location, companions ?? probe, latest);
  });

/** Why a program is not updated from the Tools page, or `null` when it is. */
const notUpdatable = (spec: ToolSpec, location: ToolLocation): string | null => {
  if (spec.updater === null) return `${spec.name} is updated with the Hoard image.`;
  if (location.source === "env") {
    return `${spec.name} is set by ${TOOL_ENV_VARS[spec.id]}; Hoard does not update it.`;
  }
  if (hostArch() === null) return `GitHub has no ${spec.name} build for this machine.`;
  return null;
};

/** A failed check or update in plain words: the problem it named, else the code of a failed write. */
const inWords = (error: unknown): string => {
  if (error instanceof UpdateProblem) return error.message;
  const code = error instanceof Error && "code" in error ? String(error.code) : "unknown error";
  return `The tools folder could not be written (${code}). Set TOOLS_DIR to a folder Hoard may write.`;
};

/** What Hoard keeps of a program: where it is, what it answered and the last check. */
interface Entry {
  readonly spec: ToolSpec;
  readonly location: ToolLocation;
  readonly info: ToolInfo;
  readonly found: FoundRelease | null;
  /** When {@link found} was asked for, in milliseconds since the epoch. */
  readonly checkedAt: number;
}

/**
 * {@link Tools} and {@link ToolPaths}. As the Layer is built it deletes
 * leftovers and old updates on the data volume (nothing runs yet), then runs
 * each program's version command once; later requests are answered from
 * that, and a change runs only the changed program's. A missing or broken
 * program, or one without its companions, is logged and listed with its
 * reason; it does not stop the start here (the aria2 engine checks its own
 * program and does; the others never stop it).
 *
 * @param options - Where updates go, how a program is found, and GitHub.
 */
export const toolsLayer = (
  options: ToolsOptions,
): Layer.Layer<Tools | ToolPaths, never, Settings> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const settings = yield* Settings;
      const specs = options.specs ?? TOOL_SPECS;
      const timeoutMs = options.timeoutMs ?? VERSION_TIMEOUT_MS;
      const now = options.now ?? (() => new Date());
      const github = options.github ?? new GitHub();

      for (const spec of specs) {
        if (spec.updater !== null) pruneUpdates(spec, options.toolsDir);
      }
      const entries = new Map<ToolId, Entry>();
      const first = yield* Effect.forEach(
        specs,
        (spec) => {
          const location = options.locate(spec);
          return checkWithCompanions(spec, location, timeoutMs, null).pipe(
            Effect.map((info): Entry => ({ spec, location, info, found: null, checkedAt: 0 })),
          );
        },
        { concurrency: "unbounded" },
      );
      for (const entry of first) {
        entries.set(entry.spec.id, entry);
        const tool = entry.info;
        // Deno not installed is the expected state, not a warning.
        if (tool.status !== "ok" && entry.location.installed) {
          console.warn(`${tool.name} is ${tool.status}: ${tool.reason}`);
        }
      }

      /** The entry of `id`; every spec has one, so a missing one is a defect. */
      const entryOf = (id: ToolId): Entry => {
        const entry = entries.get(id);
        if (entry === undefined) throw new Error(`No tool ${id}`);
        return entry;
      };

      /** The last check, for the program's `latest`. */
      const latestOf = (entry: Pick<Entry, "found" | "checkedAt">): ToolLatest | null =>
        entry.found === null
          ? null
          : {
              version: entry.found.version,
              publishedAt: entry.found.publishedAt,
              checkedAt: new Date(entry.checkedAt).toISOString(),
            };

      /** Finds the program again and runs its version command, keeping its last check. */
      const refresh = (id: ToolId): Effect.Effect<ToolInfo> => {
        const entry = entryOf(id);
        const location = options.locate(entry.spec);
        return checkWithCompanions(entry.spec, location, timeoutMs, latestOf(entry)).pipe(
          Effect.tap((info) => Effect.sync(() => entries.set(id, { ...entry, location, info }))),
        );
      };

      /** Runs `use` while holding the program's lock; another caller meanwhile gets {@link ToolBusy}. */
      const busy = new Set<ToolId>();
      const locked = <A, E>(id: ToolId, use: Effect.Effect<A, E>): Effect.Effect<A, E | ToolBusy> =>
        Effect.acquireUseRelease(
          Effect.suspend(() => {
            if (busy.has(id)) return Effect.fail(new ToolBusy({ id }));
            busy.add(id);
            return Effect.void;
          }),
          // A download in flight finishes even if its request goes away, and only then frees the lock.
          () => Effect.uninterruptible(use),
          () => Effect.sync(() => busy.delete(id)),
        );

      /** Fails unless the program is updated from the Tools page. */
      const updatable = (id: ToolId): Effect.Effect<Entry, ToolNotUpdatable> => {
        const entry = entryOf(id);
        const reason = notUpdatable(entry.spec, entry.location);
        return reason === null
          ? Effect.succeed(entry)
          : Effect.fail(new ToolNotUpdatable({ id, reason }));
      };

      /** The newest release, from the last check when it is fresh, else from GitHub. */
      const newest = (id: ToolId): Effect.Effect<FoundRelease, ToolUpdateFailed> =>
        Effect.suspend(() => {
          const entry = entryOf(id);
          const arch = hostArch();
          if (entry.found !== null && now().getTime() - entry.checkedAt < CHECK_TTL_MS) {
            return Effect.succeed(entry.found);
          }
          if (entry.spec.updater === null || arch === null) {
            return Effect.fail(
              new ToolUpdateFailed({ id, reason: "No updates for this program." }),
            );
          }
          const updater = entry.spec.updater;
          return Effect.tryPromise({
            try: () => github.newest(updater, arch),
            catch: (error) => new ToolUpdateFailed({ id, reason: inWords(error) }),
          }).pipe(
            Effect.tap((found) =>
              Effect.sync(() => {
                const current = entryOf(id);
                const checked = { ...current, found, checkedAt: now().getTime() };
                entries.set(id, {
                  ...checked,
                  info: { ...current.info, latest: latestOf(checked) },
                });
              }),
            ),
          );
        });

      /** Held while the EJS choice is written, so a choice made as Deno goes is the last word. */
      const ejsLock = yield* Semaphore.make(1);
      /** The EJS choice last read, used when storage cannot be read as a download starts. */
      let lastEjs = yield* settings.ejsEngine;
      /**
       * The EJS choice as it is now. A storage hiccup must not fail the
       * download, which would delete its partial files: the last one read is
       * used, as for the speed limit, and the next start reads again.
       */
      const currentEjs = settings.ejsEngine.pipe(
        Effect.map((engine) => (lastEjs = engine)),
        // Storage failures are defects (see the Settings port).
        Effect.catchDefect(() =>
          Effect.logWarning("The EJS choice could not be read; the last one read is used").pipe(
            Effect.map(() => lastEjs),
          ),
        ),
      );

      const ejs: Effect.Effect<EjsSetting> = settings.ejsEngine.pipe(
        Effect.map((engine) => ({ engine })),
      );

      const tools = Tools.of({
        list: Effect.sync(() => specs.map((spec) => entryOf(spec.id).info)),
        check: (id) =>
          updatable(id).pipe(
            Effect.andThen(() => locked(id, newest(id))),
            Effect.map(() => entryOf(id).info),
          ),
        update: (id, version) =>
          updatable(id).pipe(
            Effect.andThen(({ spec }) =>
              locked(
                id,
                Effect.gen(function* () {
                  const found = yield* newest(id);
                  if (version !== undefined && version !== found.version) {
                    return yield* new ToolVersionChanged({ id, latest: found.version });
                  }
                  yield* Effect.tryPromise({
                    try: () =>
                      installRelease(spec, found, {
                        github,
                        toolsDir: options.toolsDir,
                        timeoutMs,
                        now,
                      }),
                    catch: (error) => new ToolUpdateFailed({ id, reason: inWords(error) }),
                    // It can fail after the switch, so what is in use is read again either way.
                  }).pipe(Effect.tapError(() => refresh(id)));
                  return yield* refresh(id);
                }),
              ),
            ),
          ),
        removeUpdate: (id) =>
          updatable(id).pipe(
            Effect.andThen(({ spec }) =>
              locked(
                id,
                ejsLock.withPermit(
                  Effect.gen(function* () {
                    // Deno going: the challenge code goes back to QuickJS-NG first, so a stop
                    // in between never leaves a removed Deno chosen for a later install.
                    const wasChosen = id === "deno" && (yield* settings.ejsEngine) === "deno";
                    if (wasChosen) lastEjs = yield* settings.setEjsEngine("quickjs");
                    yield* Effect.try({
                      try: () => removeCurrent(spec, options.toolsDir),
                      catch: (error) => new ToolUpdateFailed({ id, reason: inWords(error) }),
                      // As for an update: it can fail after the link is gone. When it is still
                      // there and runs, the choice of it stands, as the removal did not happen.
                    }).pipe(
                      Effect.tapError(() =>
                        Effect.gen(function* () {
                          const { status } = yield* refresh(id);
                          if (wasChosen && status === "ok") {
                            lastEjs = yield* settings.setEjsEngine("deno");
                          }
                        }).pipe(
                          // The answer stays that the removal failed.
                          Effect.catchDefect(() =>
                            Effect.logWarning(
                              "Deno is still installed, but could not be chosen again",
                            ),
                          ),
                        ),
                      ),
                    );
                    return yield* refresh(id);
                  }),
                ),
              ),
            ),
          ),
        ejs,
        setEjs: (engine) =>
          ejsLock.withPermit(
            Effect.suspend(() => {
              if (engine === "deno" && entries.get("deno")?.info.status !== "ok") {
                return Effect.fail(new EjsEngineUnavailable({ engine }));
              }
              return settings
                .setEjsEngine(engine)
                .pipe(Effect.map((stored) => ({ engine: (lastEjs = stored) })));
            }),
          ),
      });

      const paths = ToolPaths.of({
        path: (id) => Effect.sync(() => entryOf(id).location.path),
        jsRuntime: currentEjs.pipe(
          Effect.map((engine) => {
            const deno = entries.get("deno");
            return engine === "deno" && deno?.info.status === "ok"
              ? { engine: "deno" as const, path: deno.location.path }
              : { engine: "quickjs" as const, path: entryOf("quickjs").location.path };
          }),
        ),
      });

      return Context.make(Tools, tools).pipe(Context.add(ToolPaths, paths));
    }),
  );
