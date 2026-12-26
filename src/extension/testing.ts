/** In-memory stand-ins for the browser, for tests of the extension. */
import { treaty } from "@elysiajs/eden";
import { Effect, Layer, Option, Redacted } from "effect";

import type { CaptureRules } from "../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../domain/captureMatch.ts";
import type { Cookie } from "../domain/Job.ts";
import { type App, createApp } from "../server/app.ts";
import type { ApiRuntime } from "../server/routes/access.ts";
import { TEST_KEY, testRuntime } from "../server/testing.ts";
import {
  ActiveTab,
  BrowserError,
  CaptureSwitch,
  CookieJar,
  ExtensionPage,
  FeatureStore,
  HostAccess,
  PendingDownloads,
  RulesStore,
  SettingsStore,
} from "./shared/Browser.ts";
import { clientConfig, HoardClient } from "./shared/HoardClient.ts";
import { type Features, NO_FEATURES } from "./shared/featureModel.ts";
import type { OptionalApi } from "./shared/grants.ts";
import type { PendingDownload, Settings } from "./shared/Settings.ts";
import { type FoundStream, offer } from "./shared/streams.ts";
import { ALL_SITES } from "./shared/url.ts";

/** Saved settings that the fake server accepts. */
export const SAVED: Settings = {
  server: "http://localhost",
  apiKey: Redacted.make(TEST_KEY),
  cookies: true,
};

/** A click on a link to a file behind a login. */
export const PENDING: PendingDownload = {
  url: "https://files.example.com/get/report.pdf#page=2",
  pageUrl: "https://example.com/library?sort=new",
  frameUrl: null,
  storeId: "0",
  partitionKey: null,
};

/** "Send page to Hoard" on a video's page. */
export const PAGE: PendingDownload = {
  kind: "page",
  url: "https://www.youtube.com/watch?v=abc#t=10",
  pageUrl: "https://www.youtube.com/watch?v=abc#t=10",
  frameUrl: null,
  storeId: "0",
  partitionKey: null,
};

/** A session cookie of the site in {@link PENDING}. */
export const COOKIE: Cookie = {
  domain: "files.example.com",
  path: "/",
  name: "session",
  value: "secret",
  secure: true,
  httpOnly: true,
  hostOnly: true,
};

/** A `fetch` that never reaches anything, as for a server that is down. */
export const refuse: typeof fetch = Object.assign(
  () => Promise.reject(new TypeError("Failed to fetch")),
  { preconnect: fetch.preconnect },
);

/** What a test starts with. */
export interface Setup {
  readonly settings?: Settings | null;
  readonly pending?: Readonly<Record<string, PendingDownload>>;
  readonly cookies?: ReadonlyArray<Cookie>;
  readonly granted?: ReadonlyArray<string>;
  /** What the user answers when Chrome asks for access. */
  readonly grants?: boolean;
  /** Chrome refuses to take access back. */
  readonly keepsAccess?: boolean;
  /** Chrome says it took access back, and has not. */
  readonly lingers?: boolean;
  /** Chrome answers `false` when asked to take access back, and keeps it. */
  readonly declines?: boolean;
  /**
   * Chrome's coverage rule: access to all sites covers every host, so a host
   * asked for meanwhile gets no grant of its own, and taking all sites back
   * takes every host with it.
   */
  readonly coverage?: boolean;
  readonly runtime?: ApiRuntime;
  /** Nothing answers at the server's address. */
  readonly unreachable?: boolean;
  /** The server takes requests and never answers; `state.stalls` changes it later. */
  readonly stalls?: boolean;
  /** The popup's pause switch is off: Hoard stays out of the way. */
  readonly paused?: boolean;
  /** Chrome refuses to write the pause switch. */
  readonly pauseFails?: boolean;
  /** Chrome cannot read the pause switch. */
  readonly pauseUnreadable?: boolean;
  /** The address of the tab the popup is over; `null` for a tab without one. */
  readonly tabUrl?: string | null;
  /** The automatic features turned on. */
  readonly features?: Partial<Features>;
  /** Chrome cannot read the features. */
  readonly featuresUnreadable?: boolean;
  /** The capture rules saved. */
  readonly rules?: CaptureRules;
  /** What the worker found on the tab's page. */
  readonly found?: ReadonlyArray<FoundStream>;
}

/** The fake browser: its Layers, and what they recorded. */
export const testBrowser = ({
  settings = SAVED,
  pending = { p1: PENDING },
  cookies = [COOKIE],
  granted = [...ALL_SITES, "https://files.example.com/*"],
  grants = true,
  keepsAccess = false,
  lingers = false,
  declines = false,
  coverage = false,
  runtime = testRuntime(),
  unreachable = false,
  stalls = false,
  paused = false,
  pauseFails = false,
  pauseUnreadable = false,
  tabUrl = "https://www.youtube.com/watch?v=abc",
  features = {},
  featuresUnreadable = false,
  rules = DEFAULT_CAPTURE_RULES,
  found = [],
}: Setup = {}) => {
  const state = {
    settings: Option.fromNullishOr(settings),
    pending: new Map(Object.entries(pending)),
    granted: new Set(granted),
    /** Origins asked for, one entry per prompt. */
    requested: [] as Array<ReadonlyArray<string>>,
    /** Which permission calls were made, in order. */
    permissionCalls: [] as Array<"request" | "remove">,
    shown: [] as Array<string>,
    /** What a reload of the window would say beside the job. */
    notice: null as string | null,
    settingsOpened: 0,
    /** Addresses opened in new tabs. */
    tabs: [] as Array<string>,
    /** How often cookies were read. */
    cookieReads: 0,
    /** Requests that reached the server: their path, and the `Authorization` header sent. */
    requests: [] as Array<{ readonly path: string; readonly authorization: string | null }>,
    stalls,
    paused,
    /** Download windows opened, by the pending id each shows. */
    windows: [] as Array<string>,
    features: { ...NO_FEATURES, ...features },
    rules,
    /** The optional APIs Chrome grants. */
    apis: new Set<OptionalApi>([
      ...(features.downloads === true ? (["downloads"] as const) : []),
      ...(features.notify === true ? (["notifications"] as const) : []),
    ]),
    /** Notifications shown, each its title and text. */
    notified: [] as Array<string>,
    /** Addresses given back to Chrome. */
    savedInBrowser: [] as Array<string>,
    closed: false,
    found,
  };
  const everySite = () => ALL_SITES.every((site) => state.granted.has(site));
  const app = createApp(runtime);
  /** The server app in memory, noting what each request carried. */
  const recording: typeof fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      state.requests.push({
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
      });
      return state.stalls ? new Promise<Response>(() => {}) : app.handle(request);
    },
    { preconnect: fetch.preconnect },
  );

  const layer = Layer.mergeAll(
    Layer.succeed(SettingsStore, {
      load: Effect.sync(() => state.settings),
      save: (next) =>
        Effect.sync(() => {
          state.settings = Option.some(next);
        }),
      clear: Effect.sync(() => {
        state.settings = Option.none();
      }),
    }),
    Layer.succeed(HostAccess, {
      has: (origins) =>
        Effect.sync(
          () => (coverage && everySite()) || origins.every((origin) => state.granted.has(origin)),
        ),
      granted: Effect.sync(() => [...state.granted]),
      request: (origins, apis = []) =>
        Effect.sync(() => {
          state.requested.push(origins);
          state.permissionCalls.push("request");
          const covered = coverage && everySite();
          if (grants && !covered) for (const origin of origins) state.granted.add(origin);
          if (grants) for (const api of apis) state.apis.add(api);
          return grants;
        }),
      removeApis: (apis) =>
        Effect.sync(() => {
          for (const api of apis) state.apis.delete(api);
        }),
      remove: (origins) =>
        keepsAccess
          ? Effect.fail(new BrowserError({ reason: "Chrome could not remove the access" }))
          : Effect.sync(() => {
              state.permissionCalls.push("remove");
              if (declines) return false;
              if (lingers) return true;
              for (const origin of origins) state.granted.delete(origin);
              if (coverage && origins.some((origin) => ALL_SITES.includes(origin))) {
                state.granted.clear();
              }
              return true;
            }),
    }),
    Layer.succeed(CaptureSwitch, {
      paused: pauseUnreadable
        ? Effect.fail(new BrowserError({ reason: "Chrome could not read the switch" }))
        : Effect.sync(() => state.paused),
      setPaused: (next) =>
        pauseFails
          ? Effect.fail(new BrowserError({ reason: "Chrome could not write the switch" }))
          : Effect.sync(() => {
              state.paused = next;
            }),
    }),
    Layer.succeed(FeatureStore, {
      load: featuresUnreadable
        ? Effect.fail(new BrowserError({ reason: "Chrome could not read the features" }))
        : Effect.sync(() => state.features),
      save: (next) => Effect.sync(() => void (state.features = next)),
    }),
    Layer.succeed(RulesStore, {
      load: Effect.sync(() => state.rules),
      save: (next) => Effect.sync(() => void (state.rules = next)),
      clear: Effect.sync(() => void (state.rules = DEFAULT_CAPTURE_RULES)),
    }),
    Layer.succeed(ActiveTab, {
      found: Effect.sync(() => state.found),
      clearFound: Effect.sync(() => void (state.found = [])),
      sendStream: (url) =>
        Effect.sync(() => {
          const stream = state.found.find((one) => one.url === url);
          if (stream === undefined) return false;
          const id = `stream-${state.windows.length + 1}`;
          state.pending.set(id, {
            kind: "stream",
            url,
            pageUrl: tabUrl ?? "",
            frameUrl: stream.origin,
            storeId: "0",
            partitionKey: null,
            title: "A film",
            subtitles: offer(state.found).subtitles.map(({ url, format = "vtt", origin }) => ({
              url,
              format,
              frameUrl: origin,
              partitionKey: null,
            })),
          });
          state.windows.push(id);
          return true;
        }),
      sendPage: Effect.sync(() => {
        if (tabUrl === null) return false;
        const id = `page-${state.windows.length + 1}`;
        state.pending.set(id, {
          kind: "page",
          url: tabUrl,
          pageUrl: tabUrl,
          frameUrl: null,
          storeId: "0",
          partitionKey: null,
        });
        state.windows.push(id);
        return true;
      }),
    }),
    Layer.succeed(PendingDownloads, {
      get: (id) => Effect.sync(() => Option.fromNullishOr(state.pending.get(id))),
      set: (id, next) => Effect.sync(() => void state.pending.set(id, next)),
      remove: (id) => Effect.sync(() => void state.pending.delete(id)),
    }),
    Layer.succeed(CookieJar, {
      collect: () =>
        Effect.sync(() => {
          state.cookieReads += 1;
          return cookies;
        }),
    }),
    Layer.succeed(ExtensionPage, {
      userAgent: "TestBrowser/1.0",
      openSettings: Effect.sync(() => {
        state.settingsOpened += 1;
      }),
      openTab: (url) => Effect.sync(() => void state.tabs.push(url)),
      saveInBrowser: (url) => Effect.sync(() => void state.savedInBrowser.push(url)),
      notify: (title, message) =>
        Effect.sync(() => void state.notified.push(`${title}: ${message}`)),
      close: Effect.sync(() => void (state.closed = true)),
      showsJob: (jobId, notice) =>
        Effect.sync(() => {
          state.shown.push(jobId);
          state.notice = notice;
        }),
    }),
    // The real server app, called in memory; or nothing at all.
    Layer.succeed(HoardClient, {
      connect: ({ apiKey }) =>
        treaty<App>(unreachable ? "http://hoard.invalid" : "http://localhost", {
          ...clientConfig(apiKey),
          fetcher: unreachable ? refuse : recording,
        }),
    }),
  );

  return { layer, state, runtime };
};
