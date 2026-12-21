/** In-memory stand-ins for the browser, for tests of the extension. */
import { treaty } from "@elysiajs/eden";
import { Effect, Layer, Option, Redacted } from "effect";

import type { Cookie } from "../domain/Job.ts";
import { createApp } from "../server/app.ts";
import type { ApiRuntime } from "../server/routes/jobs.ts";
import { TEST_ADMIN_KEY, testRuntime } from "../server/testing.ts";
import {
  BrowserError,
  CookieJar,
  ExtensionPage,
  HostAccess,
  PendingDownloads,
  SettingsStore,
} from "./shared/Browser.ts";
import { clientConfig, HoardClient } from "./shared/HoardClient.ts";
import type { PendingDownload, Settings } from "./shared/Settings.ts";
import { ALL_SITES } from "./shared/url.ts";

/** Saved settings that the fake server accepts. */
export const SAVED: Settings = {
  server: "http://localhost",
  apiKey: Redacted.make(TEST_ADMIN_KEY),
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
  /**
   * Chrome's coverage rule: access to all sites covers every host, so a host
   * asked for meanwhile gets no grant of its own, and taking all sites back
   * takes every host with it.
   */
  readonly coverage?: boolean;
  readonly runtime?: ApiRuntime;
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
  coverage = false,
  runtime = testRuntime(),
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
    settingsOpened: 0,
    /** How often cookies were read. */
    cookieReads: 0,
  };
  const everySite = () => ALL_SITES.every((site) => state.granted.has(site));
  const app = createApp(runtime);

  const layer = Layer.mergeAll(
    Layer.succeed(SettingsStore, {
      load: Effect.sync(() => state.settings),
      save: (next) =>
        Effect.sync(() => {
          state.settings = Option.some(next);
        }),
    }),
    Layer.succeed(HostAccess, {
      has: (origins) =>
        Effect.sync(
          () => (coverage && everySite()) || origins.every((origin) => state.granted.has(origin)),
        ),
      request: (origins) =>
        Effect.sync(() => {
          state.requested.push(origins);
          state.permissionCalls.push("request");
          const covered = coverage && everySite();
          if (grants && !covered) for (const origin of origins) state.granted.add(origin);
          return grants;
        }),
      remove: (origins) =>
        keepsAccess
          ? Effect.fail(new BrowserError({ reason: "Chrome could not remove the access" }))
          : Effect.sync(() => {
              state.permissionCalls.push("remove");
              if (lingers) return;
              for (const origin of origins) state.granted.delete(origin);
              if (coverage && origins.some((origin) => ALL_SITES.includes(origin))) {
                state.granted.clear();
              }
            }),
    }),
    Layer.succeed(PendingDownloads, {
      get: (id) => Effect.sync(() => Option.fromNullishOr(state.pending.get(id))),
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
      showsJob: (jobId) => Effect.sync(() => void state.shown.push(jobId)),
    }),
    // The real server app, called in memory.
    Layer.succeed(HoardClient, {
      connect: ({ apiKey }) => treaty(app, clientConfig(apiKey)),
    }),
  );

  return { layer, state, runtime };
};
