import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { ActiveTab } from "../../shared/Browser.ts";
import { GetPaused, SetPaused } from "../../shared/capture.ts";
import { OpenDashboard, OpenSettings } from "../../shared/commands.ts";
import { GetFeatures } from "../../shared/features.ts";
import {
  Connection,
  connectionPill,
  GetConnection,
  GetDashboard,
} from "../../shared/connection.ts";
import { brandMark, pill, spinner } from "../../shared/parts.ts";
import { type FoundStream, offer, shortName } from "../../shared/streams.ts";
import { GetStreams } from "../queries/GetStreams.ts";

/** Facts the popup reacts to. */
export const PopupMessage = UiSchema.TaggedEnum({
  ClickedOpenDashboard: {},
  ClickedOpenSettings: {},
  ClickedSendPage: {},
  SentPage: {},
  ClickedStream: { url: Schema.String },
  ClickedClear: {},
  CompletedClear: {},
  FailedSendPage: { reason: Schema.String },
  ToggledPaused: {},
});

/**
 * Hands the tab's page to the download window, which looks it up and asks
 * what to take. Sent by hand, so the pause switch does not apply.
 */
export class SendThisPage extends Command.Service<SendThisPage>()("extension/SendThisPage", {
  success: PopupMessage,
}) {
  /** Runs over {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return () =>
        tab.sendPage.pipe(
          Effect.match({
            onSuccess: (sent) =>
              sent
                ? PopupMessage.SentPage()
                : PopupMessage.FailedSendPage({
                    reason: "This tab has no web page to send. Open the page, then try again.",
                  }),
            onFailure: ({ reason }) => PopupMessage.FailedSendPage({ reason }),
          }),
        );
    }),
  );
}

/** Hands a stream found on the tab's page to the download window. */
export class SendStream extends Command.Service<SendStream>()("extension/SendStream", {
  args: { url: Schema.String },
  success: PopupMessage,
}) {
  /** Runs over {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return ({ url }) =>
        tab.sendStream(url).pipe(
          Effect.match({
            onSuccess: (sent) =>
              sent
                ? PopupMessage.SentPage()
                : PopupMessage.FailedSendPage({
                    reason: "That page is gone. Play the video again, then reopen this.",
                  }),
            onFailure: ({ reason }) => PopupMessage.FailedSendPage({ reason }),
          }),
        );
    }),
  );
}

/** Empties the list of streams found on the tab's page. */
export class ClearStreams extends Command.Service<ClearStreams>()("extension/ClearStreams", {
  success: PopupMessage,
  invalidates: () => [GetStreams],
}) {
  /** Runs over {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return () =>
        tab.clearFound.pipe(
          Effect.match({
            onSuccess: () => PopupMessage.CompletedClear(),
            onFailure: ({ reason }) => PopupMessage.FailedSendPage({ reason }),
          }),
        );
    }),
  );
}

type H = Html.H<typeof PopupMessage.Type>;

/** The host of an address, which is what a person recognises. */
export const hostOf = (server: string): string => URL.parse(server)?.host ?? server;

/**
 * What stands in the way, and what to do next; nothing while all is well, as
 * the pill in the header says so already.
 */
const trouble = (h: H, connection: Connection, hintId: string) => {
  const card = (server: string | null, text: string) =>
    h.section
      .class(`${CARD} space-y-1 p-4`)
      .attr("aria-label", "Connection")
      .children(
        server === null || server === ""
          ? null
          : h.p
              .class("truncate font-mono text-sm font-medium")
              .attr("title", server)
              .children(hostOf(server)),
        h.p.class(HINT).attr("id", hintId).children(text),
      );
  return Connection.match(connection, {
    NoServer: () => card(null, "Set the server address and API key in the settings first."),
    Unreachable: ({ server, reason }) => card(server, reason),
    WrongKey: ({ server }) =>
      card(
        server,
        "The server refused the saved API key. Make a new one in the dashboard, under API keys, and save it in the settings.",
      ),
    Connected: () => null,
  });
};

/** One address found on the page, with its button. */
const streamRow = (h: H, stream: FoundStream, sending: boolean) => {
  const name = shortName(stream.url);
  return h.li
    .key(stream.url)
    .class("flex items-center gap-2 py-1.5")
    .children(
      h.span
        .class(
          "shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[0.6875rem] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
        )
        .children(stream.kind.toUpperCase()),
      h.div
        .class("min-w-0 flex-1")
        .attr("title", stream.url)
        .children(
          h.p.class("truncate text-sm font-medium").children(name),
          h.p.class(`truncate text-xs ${HINT}`).children(new URL(stream.url).host),
        ),
      button(h, {
        kind: "icon",
        label: `Download ${name}`,
        icon: "download",
        softDisabled: sending,
        onClick: PopupMessage.ClickedStream({ url: stream.url }),
      }),
    );
};

/** The streams found on this page; their qualities, loaded later, are folded away. */
const streamsCard = (
  h: H,
  titleId: string,
  found: ReadonlyArray<FoundStream>,
  sending: boolean,
) => {
  const { streams, others, subtitles } = offer(found);
  const list = (some: ReadonlyArray<FoundStream>) =>
    h.ul
      .class("divide-y divide-slate-200 dark:divide-slate-800")
      .children(some.map((stream) => streamRow(h, stream, sending)));
  return h.section
    .class(`${CARD} p-4`)
    .attr("aria-labelledby", titleId)
    .children(
      h.div.class("flex min-h-9 items-center justify-between gap-2").children(
        h.h2.class("text-sm font-medium").attr("id", titleId).children("Streams on this page"),
        found.length === 0
          ? null
          : button(h, {
              kind: "text",
              label: "Clear",
              attrs: { "aria-describedby": titleId },
              onClick: PopupMessage.ClickedClear(),
            }),
      ),
      streams.length === 0
        ? h.p
            .class(`mt-0.5 ${HINT}`)
            .children(
              "None found yet. On YouTube and similar sites, use Send this page. Elsewhere, play the video, or reload its page, then open this again.",
            )
        : h.div
            .class("mt-1 max-h-64 overflow-y-auto")
            .children(
              list(streams),
              others.length === 0
                ? null
                : h.details
                    .class("mt-1 text-sm")
                    .children(
                      h.summary
                        .class(`cursor-pointer ${HINT}`)
                        .children(`Other addresses (${others.length})`),
                      list(others),
                    ),
            ),
      streams.length === 0 || subtitles.length === 0
        ? null
        : h.p
            .class(`mt-2 text-xs ${HINT}`)
            .children(
              `${subtitles.length} subtitle ${subtitles.length === 1 ? "file" : "files"} found: pick them in the next step.`,
            ),
    );
};

/** The toolbar popup, without its Layers, for tests. */
export const PopupNoDeps = Html.component({
  name: "Popup",
  props: Schema.Struct({ extensionVersion: Schema.String }),
  model: Schema.Struct({
    /** Why the page could not be sent; `null` until it fails. */
    sendError: Schema.NullOr(Schema.String),
  }),
  message: PopupMessage,
  queries: {
    connection: { query: GetConnection, args: () => ({}) },
    dashboard: { query: GetDashboard, args: () => ({}) },
    paused: { query: GetPaused, args: () => ({}) },
    features: { query: GetFeatures, args: () => ({}) },
    streams: { query: GetStreams, args: () => ({}) },
  },
}).make({
  init: () => ({ sendError: null }),
  update: {
    ClickedSendPage: ($) => $.evolve({ sendError: () => null }).run(SendThisPage.make()),
    ClickedClear: ($) => $.evolve({ sendError: null }).run(ClearStreams.make()),
    CompletedClear: ($) => $.model,
    ClickedStream: ($, { url }) =>
      $.evolve({ sendError: () => null }).run(SendStream.make({ url })),
    // The window opens, and Chrome closes the popup.
    SentPage: ($) => $.model,
    FailedSendPage: ($, { reason }) => $.evolve({ sendError: () => reason }),
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    // The switch shows the stored state, so the new one is its opposite.
    ToggledPaused: ($) =>
      Option.match(AsyncResult.value($.queries.paused), {
        onNone: () => $.model,
        onSome: (paused) =>
          // Unreadable: the switch is disabled, and a write would guess the state.
          paused === null ? $.model : $.run(SetPaused.make({ paused: !paused })),
      }),
  },
  view: (h, model) => {
    const connection = AsyncResult.isSuccess(h.queries.connection)
      ? h.queries.connection.value
      : null;
    // From the saved settings alone, `undefined` while they are read: a server
    // that is slow to answer, or does not, leaves its dashboard a click away.
    const dashboard = AsyncResult.isSuccess(h.queries.dashboard)
      ? h.queries.dashboard.value
      : undefined;
    const hintId = h.id("hint");
    // `undefined` while storage is read; the switch waits for the stored answer.
    const paused = AsyncResult.isSuccess(h.queries.paused) ? h.queries.paused.value : undefined;
    const switchId = h.id("active");
    const switchHint = h.id("active-hint");
    const features = Option.getOrNull(AsyncResult.value(h.queries.features));
    const found = Option.getOrElse(
      AsyncResult.value(h.queries.streams),
      (): ReadonlyArray<FoundStream> => [],
    );
    return h.main
      .class(
        "space-y-3 bg-linear-to-br from-emerald-50 via-white to-slate-100 p-4 dark:from-emerald-950/50 dark:via-slate-950 dark:to-slate-900",
      )
      .children(
        h.header.class("flex items-center gap-3").children(
          brandMark(h, "size-10 rounded-xl shadow-sm"),
          h.div
            .class("min-w-0 flex-1")
            .children(
              h.h1.class("text-lg leading-tight font-semibold tracking-tight").children("Hoard"),
              h.p
                .class("truncate text-xs text-slate-600 dark:text-slate-400")
                .children("Download manager"),
            ),
          // Always present, so the answer is announced when it arrives.
          h.div
            .attr("role", "status")
            .children(
              connection === null
                ? h.span
                    .class(`inline-flex items-center gap-1.5 text-xs font-medium ${HINT}`)
                    .children(spinner(h), "Checking…")
                : pill(h, connectionPill(connection)),
            ),
        ),
        connection === null ? null : trouble(h, connection, hintId),
        // Not before the list is read: an empty one says that nothing was found.
        features?.streams === true && !AsyncResult.isInitial(h.queries.streams)
          ? streamsCard(h, h.id("streams"), found, h.isRunning(SendStream))
          : null,
        h.section
          .class(`${CARD} flex items-center gap-3 p-4`)
          .attr("aria-label", "Automatic capture")
          .children(
            h.div
              .class("min-w-0 flex-1")
              .children(
                h.label
                  .class("text-sm font-medium")
                  .attr("for", switchId)
                  .children("Catch downloads automatically"),
                paused === null
                  ? h.p
                      .class(`mt-0.5 ${HINT}`)
                      .attr("id", switchHint)
                      .children(
                        "Chrome could not read this switch. Reopen this popup to try again.",
                      )
                  : null,
              ),
            toggleSwitch(h, {
              id: switchId,
              checked: paused === false,
              disabled: paused === undefined || paused === null || h.isRunning(SetPaused),
              ...(paused === null ? { describedBy: switchHint } : {}),
              onChange: PopupMessage.ToggledPaused(),
            }),
          ),
        h.div.class("space-y-2").children(
          button(h, {
            kind: "icon-text",
            label: "Send this page",
            busyLabel: "Sending…",
            icon: "link",
            className: "w-full",
            busy: h.isRunning(SendThisPage),
            // Still focusable without a server, so the hint that says why is read with it.
            softDisabled: typeof dashboard !== "string",
            attrs: { "aria-describedby": dashboard === null ? hintId : undefined },
            onClick: PopupMessage.ClickedSendPage(),
          }),
          // Always in the popup, so the reason is announced when it appears.
          h.div
            .attr("role", "alert")
            .children(
              model.sendError === null ? null : Notice(h, "danger").children(model.sendError),
            ),
        ),
        // Drawn afresh once the settings are read, so `autofocus` lands on the next step.
        h.div
          .key(dashboard === undefined ? "waiting" : "ready")
          .class("flex items-center gap-2")
          .children(
            button(h, {
              kind: "icon-text",
              tone: "primary",
              label: "Open Dashboard",
              icon: "external",
              className: "flex-1",
              // Still focusable without a server, so the hint that says why is read with it.
              softDisabled: typeof dashboard !== "string",
              autofocus: typeof dashboard === "string",
              attrs: { "aria-describedby": dashboard === null ? hintId : undefined },
              onClick: PopupMessage.ClickedOpenDashboard(),
            }),
            button(h, {
              kind: "icon",
              label: "Settings",
              icon: "settings",
              autofocus: dashboard === null,
              onClick: PopupMessage.ClickedOpenSettings(),
            }),
          ),
      );
  },
});

/** The toolbar popup. Entry modules provide the platform. */
export const Popup = PopupNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetConnection.layer,
      GetDashboard.layer,
      GetPaused.layer,
      GetFeatures.layer,
      GetStreams.layer,
      SendStream.layer,
      ClearStreams.layer,
      SetPaused.layer,
      OpenDashboard.layer,
      OpenSettings.layer,
      SendThisPage.layer,
    ),
  ),
);
