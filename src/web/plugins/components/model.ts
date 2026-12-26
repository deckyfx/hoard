/**
 * What the Plugins page and the Plugin market share: their Model, messages
 * and events. Both install the same way, so they are two views of one page.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { InstalledPlugin, PluginMarket, PluginPreview } from "../../../domain/Plugin.ts";

/** What is running for one plugin. */
export const PluginAction = Schema.Literals(["read", "switch", "back", "remove"]);

/** Decoded form of {@link PluginAction}. */
export type PluginAction = typeof PluginAction.Type;

/** Facts the plugin pages react to. */
export const PluginsMessage = UiSchema.TaggedEnum({
  /** A request was refused because the sign-in is gone. */
  LostSession: {},
  ClickedOpenNavigation: {},
  ChangedAddress: { value: Schema.String },
  /** The address form was sent. */
  SubmittedAddress: {},
  /** Install in the market, or Check for updates on a card: `source` is a repository. */
  ClickedRead: { source: Schema.String },
  SucceededRead: { address: Schema.String, preview: PluginPreview },
  FailedRead: { address: Schema.String, status: Schema.Finite, reason: Schema.String },
  ConfirmedInstall: {},
  ClosedInstallDialog: {},
  SucceededInstall: { plugin: InstalledPlugin },
  FailedInstall: { status: Schema.Finite, reason: Schema.String },
  ToggledPlugin: { id: Schema.String, enabled: Schema.Boolean },
  ClickedGoBack: { id: Schema.String },
  ClickedRemove: { id: Schema.String, name: Schema.String },
  ConfirmedRemove: {},
  ClosedRemoveDialog: {},
  /** A switch, "Go back" or removal was done; `text` says so. */
  SucceededChange: { id: Schema.String, text: Schema.String },
  FailedChange: { id: Schema.String, status: Schema.Finite, reason: Schema.String },
  ClickedRefresh: {},
  SucceededRefresh: { market: PluginMarket },
  FailedRefresh: { status: Schema.Finite, reason: Schema.String },
});

/** Decoded form of {@link PluginsMessage}. */
export type PluginsMessage = typeof PluginsMessage.Type;

/** What the pages tell their parent. */
export const PluginsEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** The pages' Model. The plugins live in the queries; this is what is going on. */
export const PluginsModel = Schema.Struct({
  /** The address typed. */
  address: Schema.String,
  /** Why the address typed is no good; `null` while it was not refused. */
  addressError: Schema.NullOr(Schema.String),
  /** The address being read: the one typed, or a card's repository. `null` for none. */
  reading: Schema.NullOr(Schema.String),
  /** The release waiting for a yes. */
  offer: Schema.NullOr(PluginPreview),
  installing: Schema.Boolean,
  /** Why the release could not be installed. */
  offerError: Schema.NullOr(Schema.String),
  /** The plugin whose removal waits for a yes. */
  removing: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** What runs for an installed plugin; one at a time, as the server takes them. */
  changing: Schema.NullOr(Schema.Struct({ id: Schema.String, action: PluginAction })),
  notice: Schema.NullOr(
    Schema.Struct({ tone: Schema.Literals(["success", "danger", "info"]), text: Schema.String }),
  ),
});

/** Decoded form of {@link PluginsModel}. */
export type PluginsModel = typeof PluginsModel.Type;

/** The pages' view builder, typed by their messages. */
export type H = Html.H<PluginsMessage>;
