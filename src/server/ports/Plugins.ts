import { Context, type Effect } from "effect";

import type {
  InstalledPlugin,
  PluginBusy,
  PluginList,
  PluginMarket,
  PluginNotFound,
  PluginPreview,
  PluginRefused,
  PluginSites,
  PluginUnavailable,
} from "../../domain/Plugin.ts";

/** The plugin that is for an address. */
export interface PluginClaim {
  /** Stays the same across its versions. */
  readonly id: string;
  readonly name: string;
  /** Absolute path of its `plugin.js`. */
  readonly script: string;
}

/** The plugin in use for an address, or `null`. Asked for every download, so it reads memory only. */
export type ClaimPlugin = (url: string) => PluginClaim | null;

/**
 * The site plugins: which are installed, and changing that. One change runs
 * at a time; another asked for meanwhile fails with `PluginBusy`.
 */
export class Plugins extends Context.Service<
  Plugins,
  {
    readonly list: Effect.Effect<PluginList>;
    readonly sites: Effect.Effect<PluginSites>;
    /**
     * The curated list, kept for a while; `fresh` reads it again now. Never
     * fails: without GitHub it is the last one read, or the one Hoard came with.
     */
    readonly market: (fresh?: boolean) => Effect.Effect<PluginMarket>;
    readonly claim: ClaimPlugin;
    /**
     * Reads what a repository's release is, without running or keeping any of
     * it. `address` is the repository's page, a release's page, or `owner/name`.
     */
    preview(address: string): Effect.Effect<PluginPreview, PluginRefused | PluginUnavailable>;
    /**
     * Installs that release, or replaces the version installed, which "go
     * back" can then bring back. Used from the next download on. `digest` is the
     * preview's: a release that says something else by now is refused.
     */
    install(
      source: string,
      tag: string,
      digest: string,
    ): Effect.Effect<InstalledPlugin, PluginRefused | PluginUnavailable | PluginBusy>;
    setEnabled(
      id: string,
      enabled: boolean,
    ): Effect.Effect<InstalledPlugin, PluginNotFound | PluginUnavailable | PluginBusy>;
    /** Swaps the installed version with the one before it. */
    goBack(
      id: string,
    ): Effect.Effect<
      InstalledPlugin,
      PluginNotFound | PluginRefused | PluginUnavailable | PluginBusy
    >;
    /** Deletes it, and the version before it. */
    remove(id: string): Effect.Effect<void, PluginNotFound | PluginUnavailable | PluginBusy>;
  }
>()("hoard/Plugins") {}
