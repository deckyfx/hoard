import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { GetPaused, SetPaused } from "../../shared/capture.ts";
import { OpenDashboard, OpenSettings } from "../../shared/commands.ts";
import {
  Connection,
  connectionPill,
  GetConnection,
  GetDashboard,
  serverOf,
} from "../../shared/connection.ts";
import { brandMark, pill, spinner } from "../../shared/parts.ts";
import { versionNote } from "../../shared/versions.ts";

/** Facts the popup reacts to. */
export const PopupMessage = UiSchema.TaggedEnum({
  ClickedOpenDashboard: {},
  ClickedOpenSettings: {},
  ToggledPaused: {},
});

type H = Html.H<typeof PopupMessage.Type>;

/** The host of an address, which is what a person recognises. */
export const hostOf = (server: string): string => URL.parse(server)?.host ?? server;

/** What the popup says under its header, for each state, and what to do next. */
const details = (
  h: H,
  connection: Connection,
  extensionVersion: string,
  hintId: string,
  paused: boolean,
) => {
  const server = serverOf(connection);
  const address =
    server === null || server === ""
      ? null
      : h.div.children(
          h.p
            .class(
              "text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400",
            )
            .children("Server"),
          h.p
            .class("mt-0.5 truncate font-mono text-sm font-medium")
            .attr("title", server)
            .children(hostOf(server)),
        );
  const line = (text: string) => h.p.class(HINT).attr("id", hintId).children(text);
  return Connection.match(connection, {
    NoServer: () =>
      line(
        "Set the server address and API key in the settings, then right-click a link and choose Download with Hoard.",
      ),
    Unreachable: ({ reason }) => h.div.class("space-y-2").children(address, line(reason)),
    WrongKey: () =>
      h.div
        .class("space-y-2")
        .children(
          address,
          line(
            "The server refused the saved API key. Make a new one in the dashboard, under API keys, and save it in the settings.",
          ),
        ),
    Connected: ({ version }) => {
      const note = versionNote(extensionVersion, version);
      return h.div
        .class("space-y-2")
        .children(
          address,
          line(
            paused
              ? "Paused. Turn Hoard back on to send downloads to the server."
              : "Right-click a link, image or video and choose Download with Hoard.",
          ),
          note === null ? null : Notice(h, "warning").children(note),
        );
    },
  });
};

/** The toolbar popup, without its Layers, for tests. */
export const PopupNoDeps = Html.component({
  name: "Popup",
  props: Schema.Struct({ extensionVersion: Schema.String }),
  model: Schema.Struct({}),
  message: PopupMessage,
  queries: {
    connection: { query: GetConnection, args: () => ({}) },
    dashboard: { query: GetDashboard, args: () => ({}) },
    paused: { query: GetPaused, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: {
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
  view: (h) => {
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
        h.section
          .class(`${CARD} p-4`)
          .attr("aria-label", "Connection")
          .children(
            connection === null
              ? h.p.class(HINT).children("Asking the server…")
              : details(h, connection, h.props.extensionVersion, hintId, paused === true),
          ),
        h.section
          .class(`${CARD} flex items-start gap-3 p-4`)
          .attr("aria-label", "Pause")
          .children(
            h.div.class("min-w-0 flex-1").children(
              h.label
                .class("text-sm font-medium")
                .attr("for", switchId)
                .children("Download with Hoard"),
              h.p
                .class(`mt-0.5 ${HINT}`)
                .attr("id", switchHint)
                .children(
                  paused === null
                    ? "Chrome could not read this switch, so Download with Hoard is stopped. Reopen this popup to try again."
                    : paused === true
                      ? "Paused: hidden from the right-click menu, so other download extensions have the page to themselves."
                      : "On: in the right-click menu. Turn off to stay out of the way of other download extensions.",
                ),
            ),
            toggleSwitch(h, {
              id: switchId,
              checked: paused === false,
              disabled: paused === undefined || paused === null || h.isRunning(SetPaused),
              describedBy: switchHint,
              onChange: PopupMessage.ToggledPaused(),
            }),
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
      SetPaused.layer,
      OpenDashboard.layer,
      OpenSettings.layer,
    ),
  ),
);
