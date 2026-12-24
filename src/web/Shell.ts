import { Clock, Effect, Layer, Option, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { Downloads } from "./downloads/components/Downloads.ts";
import { countByView, totalSpeed } from "./downloads/list.ts";
import { ListJobs, POLL_INTERVAL } from "./downloads/queries/ListJobs.ts";
import { JobsApi } from "./downloads/services/JobsApi.ts";
import { GetHealth } from "./health/queries/GetHealth.ts";
import { HealthApi } from "./health/services/HealthApi.ts";
import { Keys } from "./keys/components/Keys.ts";
import { ListKeys } from "./keys/queries/ListKeys.ts";
import { KeysApi } from "./keys/services/KeysApi.ts";
import { AppRoute } from "./routes.ts";
import { SaveSettings } from "./settings/commands.ts";
import { AboutPage } from "./settings/components/AboutPage.ts";
import { SpeedLimit } from "./settings/components/SpeedLimit.ts";
import { GetSettings } from "./settings/queries/GetSettings.ts";
import { SettingsApi } from "./settings/services/SettingsApi.ts";
import { GetSession } from "./session/queries/GetSession.ts";
import { SessionApi, SessionState } from "./session/services/SessionApi.ts";
import { ToolsPage } from "./tools/components/ToolsPage.ts";
import { isSignedOut } from "./shared/request.ts";
import { pushSample } from "./shared/Sparkline.ts";
import type { ApiError } from "../domain/ApiError.ts";
import { Notice } from "../ui/Notice.ts";
import { FOCUS } from "../ui/tokens.ts";
import { panel, topBar, viewHeader } from "./shell/Panel.ts";
import { DEFAULT_PREFS, Prefs, SavePrefs, Theme } from "./shell/Preferences.ts";
import { navSections } from "./shell/Nav.ts";
import { sidebar, type SpeedFacts } from "./shell/Sidebar.ts";

/** Below this width the sidebar is a drawer; `styles.css` uses the same width. */
export const NARROW = "(width < 56.25rem)";

/** Facts the app shell reacts to. */
export const ShellMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  SucceededSignOut: {},
  FailedSignOut: { reason: Schema.String },
  LostSession: {},
  ClickedCollapse: {},
  OpenedDrawer: {},
  ClosedDrawer: {},
  ToggledMenu: { menu: Schema.String, open: Schema.Boolean },
  ChoseTheme: { theme: Theme },
  /** A section heading of the sidebar was pressed: it folds, or unfolds. */
  ToggledSection: { section: Schema.String },
  /** A poll's worth of time passed: the speed card takes a sample. */
  Sampled: {},
  /** A limit from the speed card's menu, in bytes per second; `null` turns it off. */
  ChoseLimit: { bytes: Schema.NullOr(Schema.Finite) },
  SucceededSaveLimit: {},
  FailedSaveLimit: { status: Schema.Finite, reason: Schema.String },
  /** Custom… in the speed card's menu. */
  ClickedCustomLimit: {},
  ChangedWidth: { narrow: Schema.Boolean },
});

/**
 * What the shell tells the root: a call found the sign-in gone, or the
 * person changed a stored choice, which a later shell starts from.
 */
export const ShellEvents = UiSchema.TaggedEnum({
  LostSession: {},
  ChangedPrefs: Prefs.fields,
});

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

const Model = Schema.Struct({
  theme: Theme,
  collapsed: Schema.Boolean,
  /** The folded sections of the sidebar, by key. */
  folded: Prefs.fields.folded,
  drawer: Schema.Boolean,
  /** The open menu of the sidebar, by id, or `null`. */
  openMenu: Schema.NullOr(Schema.String),
  /** Total speed, one sample per poll, newest last. */
  samples: Schema.Array(Schema.Finite),
  error: Schema.NullOr(Schema.String),
});

type H = Html.H<typeof ShellMessage.Type>;

/** The stored choices as `model` holds them, with `change` applied. */
const prefsOf = (model: typeof Model.Type, change: Partial<Prefs>): Prefs => ({
  theme: change.theme ?? model.theme,
  collapsed: change.collapsed ?? model.collapsed,
  folded: change.folded ?? model.folded,
});

/**
 * Says the sign-in is gone when one of the shell's own queries finds it so. A
 * page's queries say it too, but a page with none of its own, such as About,
 * relies on these.
 */
const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut) ? ShellMessage.LostSession() : undefined;

/** The page that isn't there. */
const notFound = (h: H) =>
  panel(
    h,
    topBar(h, ShellMessage.OpenedDrawer()),
    viewHeader(h, "Page not found", "This address shows nothing."),
    h.div
      .class("px-6 py-4")
      .children(
        h.a
          .class(`font-medium text-emerald-700 underline dark:text-emerald-400 ${FOCUS}`)
          .attr("href", AppRoute.Downloads.href())
          .children("Go to the downloads"),
      ),
  );

/**
 * The signed-in frame, without its Layers, for tests: the sidebar on the
 * page background and the current page in a raised panel beside it. Below
 * {@link NARROW} the sidebar is a drawer opened from the page's top bar.
 */
export const ShellNoDeps = Html.component({
  name: "Shell",
  props: Schema.Struct({
    username: Schema.String,
    route: AppRoute,
    /** The choices stored in this browser; read once, as the shell mounts. */
    initialPrefs: Schema.optional(Prefs),
  }),
  model: Model,
  message: ShellMessage,
  events: ShellEvents,
  queries: {
    // Public, so it never finds the sign-in gone.
    health: { query: GetHealth, args: () => ({}) },
    jobs: { query: ListJobs, args: () => ({}), onChange: lostSession },
    keys: { query: ListKeys, args: () => ({}), onChange: lostSession },
    settings: { query: GetSettings, args: () => ({}), onChange: lostSession },
  },
  // A drawer or menu left open doesn't come back with Back and forward.
  restore: (model) => ({ ...model, drawer: false, openMenu: null }),
}).make({
  init: ($) => {
    const prefs = $.props.initialPrefs ?? DEFAULT_PREFS;
    return {
      theme: prefs.theme,
      collapsed: prefs.collapsed,
      folded: prefs.folded,
      drawer: false,
      openMenu: null,
      samples: [],
      error: null,
    };
  },
  update: {
    // The drawer closes first, so a failure shows in the page rather than behind the modal.
    ClickedSignOut: ($) =>
      $.evolve({ error: null, openMenu: null, drawer: false }).run(SignOut.make()),
    SucceededSignOut: ($) => $.model,
    FailedSignOut: ($, { reason }) => $.evolve({ error: reason }),
    LostSession: ($) => $.emit(ShellEvents.LostSession()),
    ClickedCollapse: ($) => {
      const prefs = prefsOf($.model, { collapsed: !$.model.collapsed });
      return $.evolve({ collapsed: prefs.collapsed, openMenu: null })
        .run(SavePrefs.make(prefs))
        .emit(ShellEvents.ChangedPrefs(prefs));
    },
    ToggledSection: ($, { section }) => {
      const folded = $.model.folded.includes(section)
        ? $.model.folded.filter((key) => key !== section)
        : [...$.model.folded, section];
      const prefs = prefsOf($.model, { folded });
      return $.evolve({ folded }).run(SavePrefs.make(prefs)).emit(ShellEvents.ChangedPrefs(prefs));
    },
    OpenedDrawer: ($) => $.evolve({ drawer: true }),
    ClosedDrawer: ($) => ($.model.drawer ? $.evolve({ drawer: false, openMenu: null }) : $.model),
    ToggledMenu: ($, { menu, open }) =>
      open
        ? $.evolve({ openMenu: menu })
        : $.model.openMenu === menu
          ? $.evolve({ openMenu: null })
          : $.model,
    ChoseTheme: ($, { theme }) => {
      const prefs = prefsOf($.model, { theme });
      return $.evolve({ theme, openMenu: null })
        .run(SavePrefs.make(prefs))
        .emit(ShellEvents.ChangedPrefs(prefs));
    },
    Sampled: ($) =>
      Option.match(AsyncResult.value($.queries.jobs), {
        onNone: () => $.model,
        onSome: (jobs) => $.evolve({ samples: (samples) => pushSample(samples, totalSpeed(jobs)) }),
      }),
    // The menu and the drawer close before the save runs, so a failure shows in the page rather
    // than behind the modal; the card shows the new limit once the settings refetch.
    ChoseLimit: ($, { bytes }) =>
      $.evolve({ error: null, openMenu: null, drawer: false }).run(
        SaveSettings.make({ settings: { downloadSpeedLimit: bytes } }).pipe(
          Command.match({
            onSuccess: () => ShellMessage.SucceededSaveLimit(),
            onFailure: ({ status, reason }) => ShellMessage.FailedSaveLimit({ status, reason }),
          }),
        ),
      ),
    SucceededSaveLimit: ($) => $.model,
    FailedSaveLimit: ($, { status, reason }) =>
      status === 401
        ? $.emit(ShellEvents.LostSession())
        : $.evolve({ error: `The speed limit was not changed. ${reason}` }),
    ClickedCustomLimit: ($) =>
      $.evolve({ openMenu: null, drawer: false }).run(
        Router.push(AppRoute, AppRoute.SpeedLimit()).pipe(Command.asNoop),
      ),
    // A drawer has no place on a wide screen, where the sidebar shows.
    ChangedWidth: ($, { narrow }) =>
      !narrow && $.model.drawer ? $.evolve({ drawer: false }) : $.model,
  },
  subscriptions: () => [
    Subscription.make(
      "sampler",
      Stream.fromEffectSchedule(Clock.currentTimeMillis, Schedule.spaced(POLL_INTERVAL)).pipe(
        Stream.map(() => ShellMessage.Sampled()),
      ),
    ),
    HtmlSubscription.onMediaQuery(NARROW, (narrow) => ShellMessage.ChangedWidth({ narrow })),
  ],
  view: (h, model) => {
    const { route, username } = h.props;
    const jobs = AsyncResult.value(h.queries.jobs);
    const keys = AsyncResult.value(h.queries.keys);
    const sections = navSections(route, {
      views: Option.getOrNull(Option.map(jobs, countByView)),
      keys: Option.getOrNull(Option.map(keys, (all) => all.length)),
    });
    const limit = Option.match(AsyncResult.value(h.queries.settings), {
      onNone: () => undefined,
      onSome: (settings) => settings.downloadSpeedLimit,
    });
    const speed: SpeedFacts | null = Option.getOrNull(
      Option.map(jobs, (all) => ({
        samples: model.samples,
        bps: totalSpeed(all),
        downloading: all.filter((job) => job.state === "downloading").length,
        queued: all.filter((job) => job.state === "queued").length,
      })),
    );
    const side = (inDrawer: boolean) =>
      sidebar(h, {
        sections,
        folded: model.folded,
        collapsed: model.collapsed,
        inDrawer,
        speed,
        limit,
        health: h.queries.health,
        theme: model.theme,
        username,
        openMenu: model.openMenu,
        signingOut: h.isRunning(SignOut),
        onToggleCollapse: ShellMessage.ClickedCollapse(),
        onCloseDrawer: ShellMessage.ClosedDrawer(),
        onFollowLink: inDrawer ? ShellMessage.ClosedDrawer() : null,
        onToggleSection: (section) => ShellMessage.ToggledSection({ section }),
        onToggleMenu: (menu, open) => ShellMessage.ToggledMenu({ menu, open }),
        onChooseTheme: (theme) => ShellMessage.ChoseTheme({ theme }),
        onSignOut: ShellMessage.ClickedSignOut(),
        onChooseLimit: (bytes) => ShellMessage.ChoseLimit({ bytes }),
        onCustomLimit: ShellMessage.ClickedCustomLimit(),
      });
    const pageEvents = {
      LostSession: () => ShellMessage.LostSession(),
      OpenedNavigation: () => ShellMessage.OpenedDrawer(),
    };

    return h.div
      .class("shell")
      .attr("data-collapsed", model.collapsed ? "" : undefined)
      .children(
        h.a
          .class(
            `sr-only z-50 rounded-lg bg-white px-4 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2 dark:bg-slate-900 ${FOCUS}`,
          )
          .attr("href", "#content")
          .children("Skip to content"),
        h.aside.class("sidebar").attr("id", "sidebar").children(side(false)),
        h.main
          .class("panel")
          .attrs({ id: "content", tabindex: "-1" })
          .children(
            model.error === null
              ? null
              : Notice(h, "danger", { announce: true, className: "m-3" }).children(model.error),
            AppRoute.match(route, {
              Downloads: (downloads) =>
                Downloads(h, { key: "downloads", props: { route: downloads }, onEmit: pageEvents }),
              Keys: () => Keys(h, { key: "keys", onEmit: pageEvents }),
              // `/settings` shows the speed limit until the app replaces the address.
              Settings: () => SpeedLimit(h, { key: "speed-limit", onEmit: pageEvents }),
              SpeedLimit: () => SpeedLimit(h, { key: "speed-limit", onEmit: pageEvents }),
              Tools: () => ToolsPage(h, { key: "tools", onEmit: pageEvents }),
              About: () => AboutPage(h, { key: "about", onEmit: pageEvents }),
              // The app shows the wizard before it ever draws the shell for this route.
              Setup: () => null,
              NotFound: () => notFound(h),
            }),
          ),
        // The narrow screen's navigation: the same sidebar in a modal drawer.
        h.dialog
          .class("drawer")
          .attr("aria-label", "Navigation")
          .attr("closedby", "any")
          .modal(model.drawer)
          .on("cancel", ShellMessage.ClosedDrawer())
          .on("close", ShellMessage.ClosedDrawer())
          .children(model.drawer ? h.div.class("drawer-sheet").children(side(true)) : null),
      );
  },
});

/** The shell with its Layers. The root provides the Eden client, clipboard and preferences. */
export const Shell = ShellNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      SignOut.layer.pipe(Layer.provide(SessionApi.layer)),
      GetHealth.layer.pipe(Layer.provide(HealthApi.layer)),
      ListJobs.layer.pipe(Layer.provide(JobsApi.layer)),
      ListKeys.layer.pipe(Layer.provide(KeysApi.layer)),
      Layer.mergeAll(GetSettings.layer, SaveSettings.layer).pipe(Layer.provide(SettingsApi.layer)),
      SavePrefs.layer,
    ),
  ),
);
