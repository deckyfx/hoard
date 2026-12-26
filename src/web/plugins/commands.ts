/**
 * The plugin pages' Commands. Each that changes something refetches the list,
 * so every card shows the server's state.
 */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { PluginsMessage } from "./components/model.ts";
import { ListMarket } from "./queries/ListMarket.ts";
import { ListPlugins } from "./queries/ListPlugins.ts";
import { PluginsApi } from "./services/PluginsApi.ts";

/** Reads what the plugin at an address is, before it is installed. */
export class ReadPlugin extends Command.Service<ReadPlugin>()("plugins/ReadPlugin", {
  args: { address: Schema.String },
  success: PluginsMessage,
}) {
  /** Runs through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return ({ address }) =>
        api.preview(address).pipe(
          Effect.match({
            onSuccess: (preview) => PluginsMessage.SucceededRead({ address, preview }),
            onFailure: ({ status, reason }) =>
              PluginsMessage.FailedRead({ address, status, reason }),
          }),
        );
    }),
  );
}

/** Installs the release that was shown, or updates to it. */
export class InstallPlugin extends Command.Service<InstallPlugin>()("plugins/InstallPlugin", {
  args: { source: Schema.String, tag: Schema.String, digest: Schema.String },
  success: PluginsMessage,
  invalidates: () => [ListPlugins],
}) {
  /** Runs through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return ({ source, tag, digest }) =>
        api.install(source, tag, digest).pipe(
          Effect.match({
            onSuccess: (plugin) => PluginsMessage.SucceededInstall({ plugin }),
            onFailure: ({ status, reason }) => PluginsMessage.FailedInstall({ status, reason }),
          }),
        );
    }),
  );
}

/** Uses a plugin, or stops using it. */
export class SwitchPlugin extends Command.Service<SwitchPlugin>()("plugins/SwitchPlugin", {
  args: { id: Schema.String, enabled: Schema.Boolean },
  success: PluginsMessage,
  invalidates: () => [ListPlugins],
}) {
  /** Runs through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return ({ id, enabled }) =>
        api.setEnabled(id, enabled).pipe(
          Effect.match({
            onSuccess: ({ name }) =>
              PluginsMessage.SucceededChange({
                id,
                text: `${name} is ${enabled ? "on" : "off"}, for downloads that start from now on.`,
              }),
            onFailure: ({ status, reason }) => PluginsMessage.FailedChange({ id, status, reason }),
          }),
        );
    }),
  );
}

/** Uses the version before again. */
export class GoBack extends Command.Service<GoBack>()("plugins/GoBack", {
  args: { id: Schema.String },
  success: PluginsMessage,
  invalidates: () => [ListPlugins],
}) {
  /** Runs through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return ({ id }) =>
        api.goBack(id).pipe(
          Effect.match({
            onSuccess: ({ name, version }) =>
              PluginsMessage.SucceededChange({ id, text: `${name} is back on ${version}.` }),
            onFailure: ({ status, reason }) => PluginsMessage.FailedChange({ id, status, reason }),
          }),
        );
    }),
  );
}

/** Deletes a plugin from the server. */
export class RemovePlugin extends Command.Service<RemovePlugin>()("plugins/RemovePlugin", {
  args: { id: Schema.String, name: Schema.String },
  success: PluginsMessage,
  invalidates: () => [ListPlugins],
}) {
  /** Runs through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return ({ id, name }) =>
        api.remove(id).pipe(
          Effect.match({
            onSuccess: () => PluginsMessage.SucceededChange({ id, text: `Removed ${name}.` }),
            onFailure: ({ status, reason }) => PluginsMessage.FailedChange({ id, status, reason }),
          }),
        );
    }),
  );
}

/** Has the server read the market's list from GitHub again. */
export class RefreshMarket extends Command.Service<RefreshMarket>()("plugins/RefreshMarket", {
  success: PluginsMessage,
  invalidates: () => [ListMarket, ListPlugins],
}) {
  /** Runs through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return () =>
        api.refreshMarket.pipe(
          Effect.match({
            onSuccess: (market) => PluginsMessage.SucceededRefresh({ market }),
            onFailure: ({ status, reason }) => PluginsMessage.FailedRefresh({ status, reason }),
          }),
        );
    }),
  );
}
