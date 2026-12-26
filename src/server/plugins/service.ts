/** The {@link Plugins} service over the plugins folder and GitHub. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { Effect, Layer, Option, Schema } from "effect";

import builtInMarket from "../../../market/plugins.json";
import {
  type InstalledPlugin,
  type MarketPlugin,
  MarketFile,
  matchesHost,
  PLUGIN_LIMITS,
  PluginBusy,
  PluginInfo,
  PluginNotFound,
  type PluginPackage,
  PluginRefused,
  PluginUnavailable,
  sharedHost,
  SOURCE,
  TAG,
} from "../../domain/Plugin.ts";
import { Plugins } from "../ports/Plugins.ts";
import { UpdateProblem } from "../tools/github.ts";
import { UnfinishedChange, PluginFolder, shownPlugin, type StoredPlugin } from "./folder.ts";
import {
  digestOf,
  NotAPlugin,
  PLUGIN_HOSTS,
  type PluginHosts,
  PluginReleases,
  readAddress,
} from "./release.ts";
import { askPlugin, PluginProblem } from "./run.ts";

/** Settings of the plugins. */
export interface PluginsOptions {
  /** The plugins folder; made when the first one is installed. */
  readonly folder: string;
  readonly hosts?: PluginHosts;
  /** How long the market's list is kept before GitHub is asked again. */
  readonly marketMillis?: number;
}

const decodeInfo = Schema.decodeUnknownOption(PluginInfo);

/** The list Hoard came with, for when GitHub cannot be asked. */
const BUILT_IN = Schema.decodeSync(MarketFile)(builtInMarket).plugins;

/** Runs a step, with its failure as one of the two a client is told. */
const attempt = <A>(
  run: () => Promise<A> | A,
): Effect.Effect<A, PluginRefused | PluginUnavailable> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (error) => {
      if (error instanceof NotAPlugin) return new PluginRefused({ reason: error.message });
      if (error instanceof UpdateProblem || error instanceof UnfinishedChange)
        return new PluginUnavailable({ reason: error.message });
      return new PluginUnavailable({
        reason: "The plugin could not be stored. Is the plugins folder writable, with space left?",
      });
    },
  });

/** {@link attempt} for a step that only touches the disk. */
const store = <A>(run: () => A): Effect.Effect<A, PluginUnavailable> =>
  attempt(run).pipe(
    Effect.catchTag("PluginRefused", ({ reason }) =>
      Effect.fail(new PluginUnavailable({ reason })),
    ),
  );

const same = (one: ReadonlyArray<string>, other: ReadonlyArray<string>): boolean =>
  one.length === other.length && one.every((entry, at) => entry === other[at]);

/** Runs a new plugin once, to see that it works and is what its `package.json` says. */
const checkRuns = async (script: string, { version, hoard }: PluginPackage): Promise<void> => {
  let answer: unknown;
  try {
    answer = await askPlugin({
      script,
      method: "info",
      params: {},
      proxyUrl: null,
      timeoutMs: PLUGIN_LIMITS.infoSeconds * 1000,
    });
  } catch (error) {
    if (!(error instanceof PluginProblem)) throw error;
    throw new NotAPlugin(
      `The plugin does not run here, so it was not installed. ${error.message}.`,
    );
  }
  const info = Option.getOrNull(decodeInfo(answer));
  if (
    info === null ||
    info.id !== hoard.id ||
    info.name !== hoard.name ||
    info.version !== version ||
    !same(info.match, hoard.match)
  ) {
    throw new NotAPlugin(
      "The plugin's program and its package.json disagree, so it was not installed.",
    );
  }
};

/**
 * The plugins of `options.folder`. They are read once, as the Layer is built,
 * without running any; what is in use then changes only through the service.
 */
export const pluginsLayer = ({
  folder: root,
  hosts = PLUGIN_HOSTS,
  marketMillis = 10 * 60_000,
}: PluginsOptions): Layer.Layer<Plugins> =>
  Layer.sync(Plugins, () => {
    const folder = new PluginFolder(root);
    const releases = new PluginReleases(hosts);
    const installed = new Map<string, StoredPlugin>();
    for (const plugin of folder.load()) {
      const { id, match } = plugin.found.hoard;
      const rival = [...installed.values()].find((one) => sharedHost(match, one.found.hoard.match));
      if (rival === undefined) installed.set(id, plugin);
      else
        console.warn(`The plugin ${id} is not used: ${rival.found.hoard.id} is for its sites too`);
    }

    let changing = false;
    /** Runs one change at a time. */
    const alone = <A, E>(change: Effect.Effect<A, E>): Effect.Effect<A, E | PluginBusy> =>
      Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (changing) return Effect.fail(new PluginBusy());
          changing = true;
          return Effect.void;
        }),
        () => change,
        () => Effect.sync(() => void (changing = false)),
      );

    const find = (id: string): Effect.Effect<StoredPlugin, PluginNotFound> =>
      Effect.suspend(() => {
        const plugin = installed.get(id);
        return plugin === undefined
          ? Effect.fail(new PluginNotFound({ id }))
          : Effect.succeed(plugin);
      });

    const shown = (plugin: StoredPlugin): InstalledPlugin =>
      shownPlugin(plugin, folder.previous(plugin.found.hoard.id));

    /** Refuses a plugin that would take another's place: its name, or a site of its. */
    const checkRoom = (source: string | null, { hoard: { id, match } }: PluginPackage) => {
      const holder = installed.get(id);
      if (
        holder !== undefined &&
        holder.record.source !== null &&
        holder.record.source !== source
      ) {
        throw new NotAPlugin(
          `${holder.record.source} is installed under the same name (${id}). Remove it first.`,
        );
      }
      for (const other of installed.values()) {
        if (other.found.hoard.id === id) continue;
        const host = sharedHost(match, other.found.hoard.match);
        if (host !== null) {
          throw new NotAPlugin(
            `${other.found.hoard.name} is already used for ${host}. Remove it first.`,
          );
        }
      }
    };

    /** Downloads, checks and puts in place a release's files. */
    const install = async (source: string, tag: string, digest: string): Promise<StoredPlugin> => {
      const found = await releases.at(source, tag);
      if (digestOf(found) !== digest) {
        throw new NotAPlugin("This release has changed since it was shown. Look at it again.");
      }
      checkRoom(source, found);
      const staged = folder.stage();
      try {
        const script = join(staged, "plugin.js");
        const sha256 = await releases.script(source, tag, script);
        writeFileSync(join(staged, "package.json"), JSON.stringify(found, null, 2));
        await checkRuns(script, found);
        const plugin: StoredPlugin = {
          found,
          record: {
            source,
            tag,
            sha256,
            installedAt: new Date().toISOString(),
            // An update leaves a plugin that was turned off, off.
            enabled: installed.get(found.hoard.id)?.record.enabled ?? true,
          },
        };
        folder.place(staged, plugin);
        installed.set(found.hoard.id, plugin);
        return plugin;
      } finally {
        folder.drop(staged);
      }
    };

    let market: { readonly plugins: ReadonlyArray<MarketPlugin>; readonly until: number } | null =
      null;

    return {
      list: Effect.sync(() =>
        [...installed.values()].map(shown).toSorted((a, b) => a.name.localeCompare(b.name)),
      ),

      sites: Effect.sync(() => ({
        match: [...installed.values()]
          .filter(({ record }) => record.enabled)
          .flatMap(({ found }) => found.hoard.match),
      })),

      market: (fresh = false) =>
        Effect.suspend(() => {
          if (!fresh && market !== null && market.until > Date.now()) {
            return Effect.succeed({ plugins: market.plugins, current: true });
          }
          return Effect.tryPromise(() => releases.market()).pipe(
            Effect.map((plugins) => {
              market = { plugins, until: Date.now() + marketMillis };
              return { plugins, current: true };
            }),
            // The last one read is newer than the one Hoard came with.
            Effect.orElseSucceed(() => ({ plugins: market?.plugins ?? BUILT_IN, current: false })),
          );
        }),

      claim: (url) => {
        const host = URL.parse(url)?.hostname;
        if (host === undefined) return null;
        for (const { found, record } of installed.values()) {
          if (record.enabled && matchesHost(found.hoard.match, host)) {
            return {
              id: found.hoard.id,
              name: found.hoard.name,
              script: folder.script(found.hoard.id),
            };
          }
        }
        return null;
      },

      preview: (address) =>
        Effect.gen(function* () {
          const read = readAddress(address);
          if (read === null) {
            return yield* new PluginRefused({
              reason: "That is not a GitHub repository, such as https://github.com/owner/plugin.",
            });
          }
          const { source } = read;
          const { tag, found } = yield* attempt(async () =>
            read.tag === null
              ? await releases.newest(source)
              : { tag: read.tag, found: await releases.at(source, read.tag) },
          );
          yield* attempt(() => checkRoom(source, found));
          const { id, name, match } = found.hoard;
          const now = installed.get(id)?.found ?? null;
          return {
            source,
            tag,
            latest: read.tag === null,
            id,
            name,
            version: found.version,
            description: found.description ?? null,
            digest: digestOf(found),
            match,
            installed: now?.version ?? null,
            added: match.filter((host) => now?.hoard.match.includes(host) !== true),
          };
        }),

      install: (source, tag, digest) =>
        !SOURCE.test(source) || !TAG.test(tag)
          ? Effect.fail(new PluginRefused({ reason: "That is not a repository and its release." }))
          : // Left alone once it started: a page that is closed must not leave half an install.
            alone(attempt(() => install(source, tag, digest)).pipe(Effect.map(shown))).pipe(
              Effect.uninterruptible,
            ),

      setEnabled: (id, enabled) =>
        alone(
          Effect.gen(function* () {
            const plugin = yield* find(id);
            const next = { ...plugin, record: { ...plugin.record, enabled } };
            yield* store(() => folder.write(id, next.record));
            installed.set(id, next);
            return shown(next);
          }),
        ),

      goBack: (id) =>
        alone(
          Effect.gen(function* () {
            const { record } = yield* find(id);
            const previous = folder.previous(id);
            if (previous === null || previous.found.hoard.id !== id) {
              return yield* new PluginRefused({
                reason: "There is no earlier version to go back to.",
              });
            }
            yield* attempt(() => checkRoom(record.source, previous.found));
            const next = { ...previous, record: { ...previous.record, enabled: record.enabled } };
            yield* store(() => folder.swap(id, next.record));
            installed.set(id, next);
            return shown(next);
          }),
        ),

      remove: (id) =>
        alone(
          Effect.gen(function* () {
            yield* find(id);
            yield* store(() => folder.remove(id));
            installed.delete(id);
          }),
        ),
    };
  });
