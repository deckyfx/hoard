/**
 * What this browser catches by itself. Everything applies at once: Chrome is
 * asked for the access a feature needs as it is turned on, and it is given back
 * as the last one that needs it is turned off.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { INPUT } from "../../../ui/tokens.ts";
import { FeatureStore, HostAccess, SettingsStore } from "../../shared/Browser.ts";
import { BYPASS_KEYS, type BypassKey, needsSites } from "../../shared/featureModel.ts";
import { GetFeatures } from "../../shared/features.ts";
import type { OptionalApi } from "../../shared/grants.ts";
import { Features } from "../../shared/Settings.ts";
import { ALL_SITES, originPattern } from "../../shared/url.ts";
import { permissionTurn } from "../turn.ts";
import { settingRow, settingsCard } from "../views/rows.ts";

/** The features that are on or off. */
const SwitchName = Schema.Literals([
  "streams",
  "downloads",
  "onlyWithKey",
  "button",
  "smallButton",
  "buttonAlways",
  "closeWhenDone",
  "notify",
]);

/** The switches of the second card, "Download window". */
const WINDOW_SWITCHES: ReadonlyArray<typeof SwitchName.Type> = ["closeWhenDone", "notify"];

/** Facts the card reacts to. */
export const CaptureMessage = UiSchema.TaggedEnum({
  Toggled: { name: SwitchName },
  ChoseKey: { key: Schema.String },
  SucceededSet: {},
  FailedSet: { reason: Schema.String },
});

/** The feature that needs each optional API. */
const API_USER = { downloads: "downloads", notifications: "notify" } as const;

const OPTIONAL_APIS = ["downloads", "notifications"] as const satisfies ReadonlyArray<OptionalApi>;

/**
 * Applies a choice of features. Access to all sites is shared with "Send
 * cookies", so it is only given back when nothing needs it.
 */
export class SetFeatures extends Command.Service<SetFeatures>()("extension/SetFeatures", {
  args: { next: Features },
  success: CaptureMessage,
  invalidates: () => [GetFeatures],
}) {
  /** Runs over permissions and storage. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const features = yield* FeatureStore;
      const access = yield* HostAccess;
      const settings = yield* SettingsStore;
      return ({ next }) =>
        Effect.gen(function* () {
          // First, while Chrome still counts the click. It asks nothing it was allowed before.
          const apis = OPTIONAL_APIS.filter((api) => next[API_USER[api]]);
          const sites = needsSites(next) ? ALL_SITES : [];
          if (apis.length + sites.length > 0 && !(yield* access.request(sites, apis))) {
            return CaptureMessage.FailedSet({
              reason: "Not turned on: Chrome was not allowed to give the access it needs.",
            });
          }
          yield* features.save(next);
          yield* access.removeApis(OPTIONAL_APIS.filter((api) => !apis.includes(api)));
          if (needsSites(next)) return CaptureMessage.SucceededSet();
          const saved = Option.getOrNull(yield* settings.load);
          if (saved?.cookies !== true && (yield* access.has(ALL_SITES))) {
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
        }).pipe(
          Effect.catch(({ reason }) => Effect.succeed(CaptureMessage.FailedSet({ reason }))),
          permissionTurn.withPermit,
        );
    }),
  );
}

/** What each key is called; Meta is the Windows or Command key. */
const KEY_NAMES: Readonly<Record<BypassKey, string>> = {
  none: "None",
  alt: "Alt",
  ctrl: "Ctrl",
  shift: "Shift",
  meta: "Windows / Command",
};

/**
 * The features as saved right now. Not an older answer kept while they are read
 * again, or after that failed: a change built on it would undo the last one.
 */
const current = <E>(
  result: AsyncResult.AsyncResult<typeof Features.Type, E>,
): Option.Option<typeof Features.Type> =>
  AsyncResult.isSuccess(result) && !result.waiting ? Option.some(result.value) : Option.none();

/** The card, without its Layers, for tests. */
export const CaptureCardNoDeps = Html.component({
  name: "CaptureCard",
  props: Schema.Struct({}),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** The last change was in "Download window", so its error shows there. */
    inWindow: Schema.Boolean,
  }),
  message: CaptureMessage,
  queries: { features: { query: GetFeatures, args: () => ({}) } },
}).make({
  init: () => ({ error: null, inWindow: false }),
  update: {
    Toggled: ($, { name }) =>
      Option.match(current($.queries.features), {
        onNone: () => $.model,
        onSome: (now) =>
          $.evolve({ error: () => null, inWindow: () => WINDOW_SWITCHES.includes(name) }).run(
            SetFeatures.make({ next: { ...now, [name]: !now[name] } }),
          ),
      }),
    ChoseKey: ($, { key }) => {
      const bypassKey = BYPASS_KEYS.find((one) => one === key);
      const now = Option.getOrNull(current($.queries.features));
      if (bypassKey === undefined || now === null) return $.model;
      // Without a key, "only with the key" would catch nothing.
      const onlyWithKey = now.onlyWithKey && bypassKey !== "none";
      return $.evolve({ error: () => null, inWindow: () => false }).run(
        SetFeatures.make({ next: { ...now, bypassKey, onlyWithKey } }),
      );
    },
    SucceededSet: ($) => $.model,
    FailedSet: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  view: (h, model) => {
    const features = Option.getOrNull(AsyncResult.value(h.queries.features));
    const busy = Option.isNone(current(h.queries.features)) || h.isRunning(SetFeatures);
    const row = (
      name: typeof SwitchName.Type,
      title: string,
      description: string,
      disabled = false,
    ) => {
      const id = h.id(name);
      const hintId = h.id(`${name}-hint`);
      return settingRow(h, {
        key: name,
        layout: "inline",
        title,
        controlId: id,
        descriptionId: hintId,
        description,
        control: toggleSwitch(h, {
          id,
          checked: features?.[name] === true,
          disabled: busy || disabled,
          describedBy: hintId,
          onChange: CaptureMessage.Toggled({ name }),
        }),
      });
    };
    // Saving over features that could not be read would turn the others off.
    const unreadable = AsyncResult.isFailure(h.queries.features)
      ? "Chrome could not read these switches. Reload this page to try again."
      : null;
    // Always there, so the reason is announced when it appears.
    const errorLine = (error: string | null) =>
      h.div
        .key("error")
        .attr("role", "alert")
        .children(
          error === null ? null : Notice(h, "danger", { className: "mb-5" }).children(error),
        );
    const keyId = h.id("key");
    const keyHint = h.id("key-hint");
    const noButton = features?.button !== true;
    const noTakeover = features?.downloads !== true;
    const capture = settingsCard(h, "Automatic capture", h.id("title")).children(
      row(
        "streams",
        "Find streams",
        "Lists the HLS and DASH videos a page plays in the popup, with their subtitles, and counts them on the icon. Chrome will ask to let Hoard access all sites.",
      ),
      row(
        "downloads",
        "Capture downloads",
        "Opens Chrome's downloads in Hoard instead, when the rules below match; the window can give one back to Chrome. Chrome will ask to let Hoard access all sites and manage downloads.",
      ),
      settingRow(h, {
        key: "bypassKey",
        layout: "inline",
        title: "Bypass key",
        controlId: keyId,
        descriptionId: keyHint,
        description: "Hold it while clicking a link to let Chrome download the file.",
        control: h.select
          .class(`${INPUT} pr-8 disabled:opacity-50`)
          .attrs({
            id: keyId,
            "aria-describedby": keyHint,
            disabled: busy || noTakeover ? "" : undefined,
          })
          .value(features?.bypassKey ?? "alt")
          .on("change", ({ value }) => CaptureMessage.ChoseKey({ key: value }))
          .children(
            BYPASS_KEYS.map((key) => h.option.key(key).attr("value", key).children(KEY_NAMES[key])),
          ),
      }),
      row(
        "onlyWithKey",
        "Capture only with the key",
        "The other way round: Chrome keeps every download, except when the key is held. Needs a key other than None.",
        noTakeover || features.bypassKey === "none",
      ),
      row(
        "button",
        "Download button on videos",
        "Puts a Download button on the videos of every page. Sites looked up for their videos, listed below, offer all their qualities; elsewhere it takes the video itself, or a stream when Find streams is on. Chrome will ask to let Hoard access all sites.",
      ),
      row("smallButton", "Small button", "Just a round icon.", noButton),
      row(
        "buttonAlways",
        "Always show the button",
        "Turned off, it appears when the pointer is over the video.",
        noButton,
      ),
      errorLine((model.inWindow ? null : model.error) ?? unreadable),
    );
    return h.div
      .class("space-y-6")
      .children(
        capture,
        settingsCard(h, "Download window", h.id("window")).children(
          row(
            "closeWhenDone",
            "Close when finished",
            "Closes a download's window a moment after it is done. One that failed stays open.",
          ),
          row(
            "notify",
            "Notify when finished",
            "Shows a notification when a download is done or failed, while its window is open. Chrome will ask to let Hoard show notifications.",
          ),
          errorLine(model.inWindow ? model.error : null),
        ),
      );
  },
});

/** The card. Entry modules provide the platform. */
export const CaptureCard = CaptureCardNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetFeatures.layer, SetFeatures.layer)),
);
