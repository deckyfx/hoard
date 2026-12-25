/**
 * What Hoard may catch by itself, each a switch that applies at once: Chrome is
 * asked for the access a feature needs as it is turned on, and it is given back
 * as it is turned off.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { FeatureStore, HostAccess, SettingsStore } from "../../shared/Browser.ts";
import { GetFeatures } from "../../shared/features.ts";
import { ALL_SITES, originPattern } from "../../shared/url.ts";
import { settingRow, settingsCard } from "../views/rows.ts";

/** Facts the card reacts to. */
export const CaptureMessage = UiSchema.TaggedEnum({
  ToggledStreams: {},
  SucceededSet: {},
  FailedSet: { reason: Schema.String },
});

/**
 * Turns "Find streams" on or off. Access to all sites is shared with "Send
 * cookies", so it is only given back when neither needs it.
 */
export class SetStreams extends Command.Service<SetStreams>()("extension/SetStreams", {
  args: { on: Schema.Boolean },
  success: CaptureMessage,
  invalidates: () => [GetFeatures],
}) {
  /** Runs over permissions and storage. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const features = yield* FeatureStore;
      const access = yield* HostAccess;
      const settings = yield* SettingsStore;
      return ({ on }) =>
        Effect.gen(function* () {
          // First, while Chrome still counts the click.
          if (on && !(yield* access.request(ALL_SITES))) {
            return CaptureMessage.FailedSet({
              reason: "Not turned on: Chrome was not allowed to give the access it needs.",
            });
          }
          yield* features.save({ streams: on });
          if (on) return CaptureMessage.SucceededSet();
          const saved = Option.getOrNull(yield* settings.load);
          if (saved?.cookies !== true) {
            yield* access.remove(ALL_SITES);
            // All sites may have covered the server: ask for it again, still on the click.
            const server = saved === null ? null : originPattern(saved.server);
            if (
              server !== null &&
              !(yield* access.has([server])) &&
              !(yield* access.request([server]))
            ) {
              return CaptureMessage.FailedSet({
                reason:
                  "Turned off, but Chrome no longer lets Hoard reach your server. Press Save.",
              });
            }
          }
          return CaptureMessage.SucceededSet();
        }).pipe(Effect.catch(({ reason }) => Effect.succeed(CaptureMessage.FailedSet({ reason }))));
    }),
  );
}

/** The card, without its Layers, for tests. */
export const CaptureCardNoDeps = Html.component({
  name: "CaptureCard",
  props: Schema.Struct({}),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: CaptureMessage,
  queries: { features: { query: GetFeatures, args: () => ({}) } },
}).make({
  init: () => ({ error: null }),
  update: {
    ToggledStreams: ($) =>
      Option.match(AsyncResult.value($.queries.features), {
        onNone: () => $.model,
        onSome: ({ streams }) =>
          $.evolve({ error: () => null }).run(SetStreams.make({ on: !streams })),
      }),
    SucceededSet: ($) => $.model,
    FailedSet: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  view: (h, model) => {
    const features = Option.getOrNull(AsyncResult.value(h.queries.features));
    const id = h.id("streams");
    const hintId = h.id("streams-hint");
    return settingsCard(h, "Automatic capture", h.id("title")).children(
      settingRow(h, {
        key: "streams",
        layout: "inline",
        title: "Find streams",
        controlId: id,
        descriptionId: hintId,
        description:
          "Lists the HLS and DASH videos a page plays in the popup, with their subtitles, and counts them on the icon. Chrome will ask to let Hoard access all sites.",
        control: toggleSwitch(h, {
          id,
          checked: features?.streams === true,
          disabled: features === null || h.isRunning(SetStreams),
          describedBy: hintId,
          onChange: CaptureMessage.ToggledStreams(),
        }),
      }),
      // Always there, so the reason is announced when it appears.
      h.div
        .key("error")
        .attr("role", "alert")
        .children(
          model.error === null
            ? null
            : Notice(h, "danger", { className: "mb-5" }).children(model.error),
        ),
    );
  },
});

/** The card. Entry modules provide the platform. */
export const CaptureCard = CaptureCardNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetFeatures.layer, SetStreams.layer)),
);
