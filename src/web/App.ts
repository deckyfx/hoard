import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, Router, UiSchema, type View } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";

import { AppRoute } from "./routes.ts";
import { FirstRun, SignInForm } from "./session/components/SignIn.ts";
import { GetSession, RecheckSession } from "./session/queries/GetSession.ts";
import { SessionApi, SessionState } from "./session/services/SessionApi.ts";
import { Shell } from "./Shell.ts";
import { brandMark, waiting } from "./shared/parts.ts";
import { FAILURE } from "./shared/styles.ts";
import { button } from "../ui/IconButton.ts";

/** Facts the root reacts to. */
export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  LostSession: {},
  SignedIn: {},
  ClickedRetry: {},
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
 * dashboard stands, then shows the first-run panel, the sign-in form or the
 * signed-in shell. A 401 anywhere in the shell asks again, which brings the
 * sign-in form back.
 */
export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    /** A sign-in ended under the user: the form says so. */
    expired: Schema.Boolean,
  }),
  message: AppMessage,
  queries: {
    session: { query: GetSession, args: () => ({}) },
  },
}).make({
  init: ($) => ({ route: $.props.route, expired: false }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    LostSession: ($) => $.evolve({ expired: true }).run(RecheckSession.make()),
    SignedIn: ($) => $.evolve({ expired: false }),
    ClickedRetry: ($) => $.run(RecheckSession.make()),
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
            h.p
              .class(`${FAILURE} text-left`)
              .attr("role", "alert")
              .children(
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
      onSuccess: ({ value }) =>
        SessionState.match(value, {
          NoAdmin: () => FirstRun(h, { key: "first-run" }),
          SignedOut: () =>
            SignInForm(h, {
              key: "sign-in",
              props: { expired: model.expired },
              onEmit: { SignedIn: () => AppMessage.SignedIn() },
            }),
          SignedIn: ({ username }) =>
            Shell(h, {
              // A new user starts a fresh shell.
              key: `shell:${username}`,
              props: { username, route: model.route },
              onEmit: { LostSession: () => AppMessage.LostSession() },
            }),
        }),
    }),
});

/** The root. Entry modules provide the Eden client, the Router and the clipboard. */
export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSession.layer, RecheckSession.layer).pipe(Layer.provide(SessionApi.layer)),
  ),
);
