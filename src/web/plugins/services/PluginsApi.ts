import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type {
  InstalledPlugin,
  PluginList,
  PluginMarket,
  PluginPreview,
} from "../../../domain/Plugin.ts";
import { type Explain, request } from "../../shared/request.ts";

/** What a refused change means: the server words most of them itself. */
const explain: Explain = ({ status, error, detail }) => {
  if (error === "PluginBusy") {
    return "Another plugin change is running. Try again when it is done.";
  }
  if (error === "PluginNotFound") return "This plugin is no longer installed.";
  return error === "PluginRefused" || status === 502 ? detail : null;
};

/** The server's plugin routes, for the signed-in admin. */
export class PluginsApi extends Context.Service<
  PluginsApi,
  {
    /** The plugins installed. */
    readonly list: Effect.Effect<PluginList, ApiError>;
    /** The curated list, which the server keeps for 10 minutes. */
    readonly market: Effect.Effect<PluginMarket, ApiError>;
    /** The curated list, read from GitHub now. */
    readonly refreshMarket: Effect.Effect<PluginMarket, ApiError>;
    /** What a repository's release is. Installs nothing. */
    preview(address: string): Effect.Effect<PluginPreview, ApiError>;
    /** Installs a release, or updates to it. */
    install(source: string, tag: string, digest: string): Effect.Effect<InstalledPlugin, ApiError>;
    setEnabled(id: string, enabled: boolean): Effect.Effect<InstalledPlugin, ApiError>;
    /** Swaps the plugin with the version before it. */
    goBack(id: string): Effect.Effect<InstalledPlugin, ApiError>;
    remove(id: string): Effect.Effect<void, ApiError>;
  }
>()("hoard/web/PluginsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    PluginsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.plugins.get()),
        market: request(() => client.api.plugins.market.get()),
        refreshMarket: request(() => client.api.plugins.market.refresh.post()),
        preview: (address) => request(() => client.api.plugins.preview.post({ address }), explain),
        install: (source, tag, digest) =>
          request(() => client.api.plugins.post({ source, tag, digest }), explain),
        setEnabled: (id, enabled) =>
          request(() => client.api.plugins({ id }).patch({ enabled }), explain),
        goBack: (id) => request(() => client.api.plugins({ id }).previous.post(), explain),
        remove: (id) =>
          request(() => client.api.plugins({ id }).delete(), explain).pipe(Effect.asVoid),
      };
    }),
  );
}
