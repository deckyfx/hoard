import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import type { ApiError } from "../domain/ApiError.ts";
import { button } from "../ui/IconButton.ts";
import type { Health } from "../domain/Health.ts";
import { Downloads } from "./downloads/components/Downloads.ts";
import { GetHealth } from "./health/queries/GetHealth.ts";
import { HealthApi } from "./health/services/HealthApi.ts";
import { Keys } from "./keys/components/Keys.ts";
import { AppRoute } from "./routes.ts";
import { GetSession } from "./session/queries/GetSession.ts";
import { SessionApi, SessionState } from "./session/services/SessionApi.ts";
import { brandMark } from "./shared/parts.ts";
import { FAILURE, FOCUS, HINT } from "./shared/styles.ts";

/** Facts the app shell reacts to. */
export const ShellMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  SucceededSignOut: {},
  FailedSignOut: { reason: Schema.String },
  LostSession: {},
});

/** What the shell tells the root: a call found the sign-in gone. */
export const ShellEvents = UiSchema.TaggedEnum({ LostSession: {} });

/** Signs out. A success stores the signed-out state, which shows the sign-in form. */
export class SignOut extends Command.Service<SignOut>()("session/SignOut", {
  success: ShellMessage,
  invalidates: () => [GetSession],
  writes: (message) =>
    message._tag === "SucceededSignOut" ? [GetSession.set({}, SessionState.SignedOut())] : [],
}) {
  /** Runs through {@link SessionApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SessionApi;
      return () =>
        api.signOut.pipe(
          Effect.match({
            onSuccess: () => ShellMessage.SucceededSignOut(),
            onFailure: ({ reason }) => ShellMessage.FailedSignOut({ reason }),
          }),
        );
    }),
  );
}

type H = Html.H<typeof ShellMessage.Type>;

/** A section link; the current one is marked by an underline as well as colour. */
const sectionLink = (h: H, href: string, label: string, current: boolean) =>
  h.li.children(
    h.a
      .class(
        `-mb-px inline-flex min-h-11 items-center border-b-2 px-1 text-sm font-medium ${FOCUS} ${
          current
            ? "border-emerald-600 text-slate-950 dark:border-emerald-400 dark:text-white"
            : "border-transparent text-slate-600 hover:border-slate-400 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
        }`,
      )
      .attrs({ href, "aria-current": current ? "page" : undefined })
      .children(label),
  );

/** Whether the server answers: a dot and a word, never colour alone. */
const health = (h: H, result: AsyncResult.AsyncResult<Health, ApiError>) => {
  const [tone, text] = AsyncResult.match(result, {
    onInitial: () => ["bg-slate-400", "Checking server"] as const,
    onFailure: () => ["bg-red-600 dark:bg-red-400", "Server unreachable"] as const,
    onSuccess: () => ["bg-emerald-600 dark:bg-emerald-400", "Server up"] as const,
  });
  return h.span
    .class(`flex items-center gap-2 ${HINT}`)
    .attr("title", text)
    .children(
      h.span.class(`size-2.5 rounded-full ${tone}`).attr("aria-hidden", "true"),
      h.span.class("sr-only sm:not-sr-only").children(text),
    );
};

/** The signed-in frame: header, sections and the current page. Without its Layers, for tests. */
export const ShellNoDeps = Html.component({
  name: "Shell",
  props: Schema.Struct({ username: Schema.String, route: AppRoute }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: ShellMessage,
  events: ShellEvents,
  queries: {
    health: { query: GetHealth, args: () => ({}) },
  },
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedSignOut: ($) => $.evolve({ error: null }).run(SignOut.make()),
    SucceededSignOut: ($) => $.model,
    FailedSignOut: ($, { reason }) => $.evolve({ error: reason }),
    LostSession: ($) => $.emit(ShellEvents.LostSession()),
  },
  view: (h, model) => {
    const { route, username } = h.props;
    return h.div.class("flex min-h-dvh w-full flex-col").children(
      h.a
        .class(
          `sr-only z-50 rounded-lg bg-white px-4 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2 dark:bg-slate-900 ${FOCUS}`,
        )
        .attr("href", "#content")
        .children("Skip to content"),
      h.header
        .class(
          "sticky top-0 z-10 border-b border-slate-300 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95",
        )
        .children(
          h.div.class("flex w-full items-center gap-3 px-4 pt-3 sm:px-6 lg:px-8").children(
            h.a
              .class(`flex items-center gap-2.5 rounded-md ${FOCUS}`)
              .attr("href", AppRoute.Downloads.href())
              .children(
                brandMark(h, "size-8"),
                h.span.class("text-lg font-semibold tracking-tight").children("Hoard"),
              ),
            h.div.class("ml-auto flex min-w-0 items-center gap-3 sm:gap-5").children(
              health(h, h.queries.health),
              h.span
                .class("min-w-0 truncate text-sm")
                .children(
                  h.span.class(`hidden md:inline ${HINT}`).children("Signed in as "),
                  h.strong.class("font-medium").children(username),
                ),
              button(h, {
                kind: "icon",
                label: "Sign out",
                icon: "signOut",
                busy: h.isRunning(SignOut),
                onClick: ShellMessage.ClickedSignOut(),
              }),
            ),
          ),
          h.nav
            .class("w-full px-4 sm:px-6 lg:px-8")
            .attr("aria-label", "Sections")
            .children(
              h.ul
                .class("flex gap-6")
                .children(
                  sectionLink(
                    h,
                    AppRoute.Downloads.href(),
                    "Downloads",
                    route._tag === "Downloads",
                  ),
                  sectionLink(h, AppRoute.Keys.href(), "API keys", route._tag === "Keys"),
                ),
            ),
        ),
      h.main
        .class("w-full flex-1 px-4 py-6 sm:px-6 lg:px-8")
        .attrs({ id: "content", tabindex: "-1" })
        .children(
          model.error === null
            ? null
            : h.p.class(`mb-4 ${FAILURE}`).attr("role", "alert").children(model.error),
          AppRoute.match(route, {
            Downloads: () =>
              Downloads(h, {
                key: "downloads",
                onEmit: { LostSession: () => ShellMessage.LostSession() },
              }),
            Keys: () =>
              Keys(h, { key: "keys", onEmit: { LostSession: () => ShellMessage.LostSession() } }),
            // The app shows the wizard before it ever draws the shell for this route.
            Setup: () => null,
            NotFound: () =>
              h.div
                .class("space-y-3")
                .children(
                  h.h1.class("text-2xl font-semibold tracking-tight").children("Page not found"),
                  h.p.children(
                    h.a
                      .class(
                        `font-medium text-emerald-700 underline dark:text-emerald-400 ${FOCUS}`,
                      )
                      .attr("href", AppRoute.Downloads.href())
                      .children("Go to the downloads"),
                  ),
                ),
          }),
        ),
    );
  },
});

/** The shell with its Layers. The root provides the Eden client and clipboard. */
export const Shell = ShellNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      SignOut.layer.pipe(Layer.provide(SessionApi.layer)),
      GetHealth.layer.pipe(Layer.provide(HealthApi.layer)),
    ),
  ),
);
