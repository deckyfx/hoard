import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema, type View } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";

import { AppRoute } from "./routes.ts";
import { SignInForm } from "./session/components/SignIn.ts";
import { GetSession, RecheckSession } from "./session/queries/GetSession.ts";
import { SessionApi, SessionState } from "./session/services/SessionApi.ts";
import { Setup } from "./setup/components/Setup.ts";
import { Shell } from "./Shell.ts";
import { DEFAULT_PREFS, Prefs } from "./shell/Preferences.ts";
import { brandMark, waiting } from "./shared/parts.ts";
import { Notice } from "../ui/Notice.ts";
import { button } from "../ui/IconButton.ts";

/** Facts the root reacts to. */
export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  LostSession: {},
  SignedIn: {},
  ClickedRetry: {},
  /** The server answered where the dashboard stands. */
  CheckedSession: {},
  /** The setup wizard made the admin: it stays up, though the dashboard could now open. */
  MadeAdmin: {},
  /** The person left the setup wizard for the dashboard. */
  FinishedSetup: {},
  /** The server says an admin exists already. */
  AlreadySetUp: {},
  /** The shell stored a new theme or sidebar choice. */
  ChangedPrefs: { prefs: Prefs },
});

/** The Speed & queue page for the address it had as the Speed limit page, else `null`. */
const settingsMoved = (route: AppRoute): AppRoute | null =>
  route._tag === "SpeedLimit" ? AppRoute.Speed() : null;

/** Replaces the current history entry with `route`, reporting nothing back. */
const replaceWith = (route: AppRoute) => Router.replace(AppRoute, route).pipe(Command.asNoop);

/**
 * Where the address should be, or `null` when it is right. With no admin every
 * path is the setup wizard; with one, `/setup` is only for the wizard still
 * running, and sends everybody else to the dashboard. The old
 * `/settings/speed-limit` address is the Speed & queue page now.
 */
export const redirectFor = (
  route: AppRoute,
  session: SessionState,
  settingUp: boolean,
): AppRoute | null =>
  SessionState.match(session, {
    NoAdmin: () => (route._tag === "Setup" ? null : AppRoute.Setup()),
    SignedOut: () => (route._tag === "Setup" ? AppRoute.Downloads() : settingsMoved(route)),
    SignedIn: () =>
      route._tag === "Setup" && !settingUp ? AppRoute.Downloads() : settingsMoved(route),
  });

/** A page with only the brand and one message, before anything else can show. */
const bare = <M, R>(h: Html.H<M>, ...children: ReadonlyArray<View.Input<M, R>>) =>
  h.main
    .class(
      "flex min-h-dvh w-full flex-col items-center justify-center gap-4 bg-slate-50 px-4 text-center dark:bg-slate-950",
    )
    .children(brandMark(h, "size-10"), ...children);

/**
 * The root without its Layers, for tests. It asks the server where the
 * dashboard stands, then shows the setup wizard, the sign-in form or the
 * signed-in shell. A 401 anywhere in the shell asks again, which brings the
 * sign-in form back.
 */
export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({
    route: AppRoute,
    /** The choices stored in this browser, read by the entry module before the first paint. */
    prefs: Schema.optional(Prefs),
  }),
  model: Schema.Struct({
    route: AppRoute,
    /** A sign-in ended under the user: the form says so. */
    expired: Schema.Boolean,
    /** The setup wizard is running, signed in or not yet. */
    settingUp: Schema.Boolean,
    /**
     * The stored choices as they are now: read at start, then kept up to date
     * by the shell, so a shell mounted after a sign-in starts from the latest.
     */
    prefs: Prefs,
  }),
  message: AppMessage,
  // The address and the choices stored in this browser say it all; an older copy of them, kept
  // in history, must not come back with a reload.
  restore: false,
  queries: {
    session: {
      query: GetSession,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? AppMessage.CheckedSession() : undefined,
    },
  },
}).make({
  init: ($) => ({
    route: $.props.route,
    expired: false,
    settingUp: false,
    prefs: $.props.prefs ?? DEFAULT_PREFS,
  }),
  update: {
    ChangedRoute: ($, { route }) => {
      const session = $.queries.session;
      const target = AsyncResult.isSuccess(session)
        ? redirectFor(route, session.value, $.model.settingUp)
        : null;
      return target === null ? $.evolve({ route }) : $.evolve({ route }).run(replaceWith(target));
    },
    CheckedSession: ($) => {
      const session = $.queries.session;
      const target = AsyncResult.isSuccess(session)
        ? redirectFor($.model.route, session.value, $.model.settingUp)
        : null;
      return target === null ? $.model : $.run(replaceWith(target));
    },
    // Also ends the wizard: a person signing in again has an admin, so lands on the dashboard.
    LostSession: ($) => $.evolve({ expired: true, settingUp: false }).run(RecheckSession.make()),
    SignedIn: ($) => $.evolve({ expired: false }),
    ClickedRetry: ($) => $.run(RecheckSession.make()),
    // Nothing refetches the session between making the account and finishing the wizard
    // (only FinishSetup invalidates it), and the wizard emits this in the same update that
    // moves it to its next step, so the wizard is never replaced by the dashboard early.
    MadeAdmin: ($) => $.evolve({ settingUp: true }),
    FinishedSetup: ($) =>
      $.evolve({ settingUp: false, route: AppRoute.Downloads() }).run(
        replaceWith(AppRoute.Downloads()),
      ),
    ChangedPrefs: ($, { prefs }) => $.evolve({ prefs: () => prefs }),
    AlreadySetUp: ($) => $.evolve({ settingUp: false }).run(RecheckSession.make()),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Hoard`), HtmlHead.lang("en")],
  view: (h, model) =>
    AsyncResult.match(h.queries.session, {
      onInitial: () => bare(h, waiting(h, "Connecting to Hoard…")),
      onFailure: () =>
        bare(
          h,
          h.div.class("w-full max-w-md space-y-4").children(
            Notice(h, "danger", { announce: true, className: "text-left" }).children(
              Option.match(AsyncResult.error(h.queries.session), {
                onNone: () => "Can't reach the Hoard server.",
                onSome: ({ reason }) => reason,
              }),
            ),
            // The only action on this page, so it is named in words too.
            button(h, {
              kind: "icon-text",
              label: "Try again",
              busyLabel: "Trying…",
              icon: "retry",
              busy: h.isRunning(RecheckSession),
              onClick: AppMessage.ClickedRetry(),
            }),
          ),
        ),
      // The wizard is one keyed child whatever the session says: it signs the admin
      // in before its last step, and must not be rebuilt when that changes.
      onSuccess: ({ value }) => {
        const wizard = () =>
          Setup(h, {
            key: "setup",
            onEmit: {
              AccountMade: () => AppMessage.MadeAdmin(),
              Finished: () => AppMessage.FinishedSetup(),
              AlreadySetUp: () => AppMessage.AlreadySetUp(),
              LostSession: () => AppMessage.LostSession(),
            },
          });
        return SessionState.match(value, {
          NoAdmin: wizard,
          SignedOut: () =>
            SignInForm(h, {
              key: "sign-in",
              props: { expired: model.expired },
              onEmit: { SignedIn: () => AppMessage.SignedIn() },
            }),
          SignedIn: ({ username }) =>
            model.settingUp
              ? wizard()
              : Shell(h, {
                  // A new user starts a fresh shell.
                  key: `shell:${username}`,
                  // `/setup` with an admin is on its way out: the dashboard shows meanwhile.
                  props: {
                    username,
                    route: model.route._tag === "Setup" ? AppRoute.Downloads() : model.route,
                    initialPrefs: model.prefs,
                  },
                  onEmit: {
                    LostSession: () => AppMessage.LostSession(),
                    ChangedPrefs: ({ prefs }) => AppMessage.ChangedPrefs({ prefs }),
                  },
                }),
        });
      },
    }),
});

/** The root. Entry modules provide the Eden client, the Router and the clipboard. */
export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSession.layer, RecheckSession.layer).pipe(Layer.provide(SessionApi.layer)),
  ),
);
