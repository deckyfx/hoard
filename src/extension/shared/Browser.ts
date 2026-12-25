import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";

import type { Cookie } from "../../domain/Job.ts";
import { selectCookies } from "./cookies.ts";
import { confirmInWindow, partitionOf, storeOf } from "./handoffWindow.ts";
import { FEATURES_KEY, PAUSED_KEY, pendingKey, SETTINGS_KEY, streamsKey } from "./keys.ts";
import {
  Features,
  NO_FEATURES,
  type PartitionKey,
  PendingDownload,
  type Settings,
} from "./Settings.ts";
import { type FoundStream, offer } from "./streams.ts";
import { ALL_SITES, isDownloadable } from "./url.ts";

/** A browser API call that failed. `reason` never contains cookies or keys. */
export class BrowserError extends Schema.TaggedError<BrowserError>()("BrowserError", {
  reason: Schema.String,
}) {}

/** Wraps a `chrome.*` promise. */
const call = <A>(run: () => Promise<A>): Effect.Effect<A, BrowserError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new BrowserError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  });

/** Settings as written to storage, with the key in the clear. */
const StoredSettings = Schema.Struct({
  server: Schema.String,
  apiKey: Schema.String,
  // Absent in settings saved before the choice was kept: cookies stay off.
  cookies: Schema.optionalKey(Schema.Boolean),
});

/** The saved settings. */
export class SettingsStore extends Context.Service<
  SettingsStore,
  {
    /** `None` until the options page has saved. */
    readonly load: Effect.Effect<Option.Option<Settings>, BrowserError>;
    save(settings: Settings): Effect.Effect<void, BrowserError>;
    /** Forgets the settings, as on first use. */
    readonly clear: Effect.Effect<void, BrowserError>;
  }
>()("extension/SettingsStore") {
  /** Implementation over `chrome.storage.local`. */
  static readonly layer = Layer.succeed(SettingsStore, {
    load: call(() => chrome.storage.local.get(SETTINGS_KEY)).pipe(
      Effect.map((items) =>
        Option.map(
          Schema.decodeUnknownOption(StoredSettings)(items[SETTINGS_KEY]),
          ({ server, apiKey, cookies }) => ({
            server,
            apiKey: Redacted.make(apiKey),
            cookies: cookies ?? false,
          }),
        ),
      ),
    ),
    save: ({ server, apiKey, cookies }) =>
      call(() =>
        chrome.storage.local.set({
          [SETTINGS_KEY]: { server, apiKey: Redacted.value(apiKey), cookies },
        }),
      ),
    clear: call(() => chrome.storage.local.remove(SETTINGS_KEY)),
  });
}

/**
 * The popup's pause switch for automatic capture: catching streams and taking
 * over Chrome's downloads, which later features add and must check. It never
 * stops a download the user sends by hand, such as Download with Hoard.
 */
export class CaptureSwitch extends Context.Service<
  CaptureSwitch,
  {
    /** `false` until the switch is first turned off. */
    readonly paused: Effect.Effect<boolean, BrowserError>;
    setPaused(paused: boolean): Effect.Effect<void, BrowserError>;
  }
>()("extension/CaptureSwitch") {
  /** Implementation over `chrome.storage.local`, which the service worker watches. */
  static readonly layer = Layer.succeed(CaptureSwitch, {
    paused: call(() => chrome.storage.local.get(PAUSED_KEY)).pipe(
      Effect.map((items) => items[PAUSED_KEY] === true),
    ),
    setPaused: (paused) => call(() => chrome.storage.local.set({ [PAUSED_KEY]: paused })),
  });
}

/**
 * The automatic features. One counts as on when it is saved as on and Chrome
 * still grants all sites, which it needs: access can be taken back in Chrome's
 * own pages.
 */
export class FeatureStore extends Context.Service<
  FeatureStore,
  {
    readonly load: Effect.Effect<Features, BrowserError>;
    save(features: Features): Effect.Effect<void, BrowserError>;
  }
>()("extension/FeatureStore") {
  /** Implementation over `chrome.storage.local`, which the service worker watches. */
  static readonly layer = Layer.succeed(FeatureStore, {
    load: call(async () => {
      const items = await chrome.storage.local.get(FEATURES_KEY);
      const saved = Schema.decodeUnknownOption(Features)(items[FEATURES_KEY]);
      const { streams } = Option.getOrElse(saved, () => NO_FEATURES);
      return {
        streams: streams && (await chrome.permissions.contains({ origins: [...ALL_SITES] })),
      };
    }),
    save: (features) => call(() => chrome.storage.local.set({ [FEATURES_KEY]: features })),
  });
}

/** The addresses the popup's tab loaded, as the worker noted them. */
const foundIn = async (tabId: number): Promise<ReadonlyArray<FoundStream>> => {
  const key = streamsKey(tabId);
  const items = await chrome.storage.session.get<Record<string, ReadonlyArray<FoundStream>>>(key);
  return items[key] ?? [];
};

/**
 * The tab the popup was opened over. Chrome shows its address to the popup
 * for that click alone (`activeTab`), so no access to sites is needed.
 */
export class ActiveTab extends Context.Service<
  ActiveTab,
  {
    /**
     * Hands the tab's page to the download window, as "Send page to Hoard"
     * does. `false` when the tab holds no web page, such as a new tab.
     */
    readonly sendPage: Effect.Effect<boolean, BrowserError>;
    /** The streams and subtitles found on the tab's page. */
    readonly found: Effect.Effect<ReadonlyArray<FoundStream>, BrowserError>;
    /** Hands one of them to the download window. `false` when the page is gone meanwhile. */
    sendStream(url: string): Effect.Effect<boolean, BrowserError>;
  }
>()("extension/ActiveTab") {
  /** Implementation over `chrome.tabs`, the cookie stores and session storage. */
  static readonly layer = Layer.succeed(ActiveTab, {
    sendPage: call(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url;
      if (url === undefined || !isDownloadable(url)) return false;
      const [storeId, partitionKey] = await Promise.all([
        storeOf(tab?.id),
        // The page is the tab's top frame.
        partitionOf(tab?.id, 0),
      ]);
      await confirmInWindow({
        kind: "page",
        url,
        pageUrl: url,
        frameUrl: null,
        storeId,
        partitionKey,
      });
      return true;
    }),
    found: call(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.id === undefined ? [] : foundIn(tab.id);
    }),
    sendStream: (url) =>
      call(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id === undefined) return false;
        const found = await foundIn(tab.id);
        const stream = found.find((one) => one.url === url);
        if (stream === undefined) return false;
        const [storeId, partitionKey] = await Promise.all([
          storeOf(tab.id),
          partitionOf(tab.id, stream.frameId),
        ]);
        await confirmInWindow({
          kind: "stream",
          url,
          pageUrl: tab.url ?? "",
          frameUrl: stream.origin,
          storeId,
          partitionKey,
          title: tab.title ?? "",
          subtitles: offer(found).subtitles.map((one) => one.url),
        });
        return true;
      }),
  });
}

/** Host permissions the user has granted. */
export class HostAccess extends Context.Service<
  HostAccess,
  {
    has(origins: ReadonlyArray<string>): Effect.Effect<boolean, BrowserError>;
    /** Every site pattern the extension holds access to, as Chrome lists them. */
    readonly granted: Effect.Effect<ReadonlyArray<string>, BrowserError>;
    /**
     * Asks the user. Chrome only allows this shortly after a click, so run it
     * before anything slow.
     */
    request(origins: ReadonlyArray<string>): Effect.Effect<boolean, BrowserError>;
    /** Gives access back. `false` when Chrome says it did not; it may also say `true` and keep it. */
    remove(origins: ReadonlyArray<string>): Effect.Effect<boolean, BrowserError>;
  }
>()("extension/HostAccess") {
  /** Implementation over `chrome.permissions`. */
  static readonly layer = Layer.succeed(HostAccess, {
    has: (origins) => call(() => chrome.permissions.contains({ origins: [...origins] })),
    granted: call(() => chrome.permissions.getAll()).pipe(
      Effect.map((permissions) => permissions.origins ?? []),
    ),
    request: (origins) => call(() => chrome.permissions.request({ origins: [...origins] })),
    remove: (origins) => call(() => chrome.permissions.remove({ origins: [...origins] })),
  });
}

/** Downloads the context menu handed over, waiting for confirmation. */
export class PendingDownloads extends Context.Service<
  PendingDownloads,
  {
    get(id: string): Effect.Effect<Option.Option<PendingDownload>, BrowserError>;
    remove(id: string): Effect.Effect<void, BrowserError>;
  }
>()("extension/PendingDownloads") {
  /** Implementation over `chrome.storage.session`. */
  static readonly layer = Layer.succeed(PendingDownloads, {
    get: (id) =>
      call(() => chrome.storage.session.get(pendingKey(id))).pipe(
        Effect.map((items) => Schema.decodeUnknownOption(PendingDownload)(items[pendingKey(id)])),
      ),
    remove: (id) => call(() => chrome.storage.session.remove(pendingKey(id))),
  });
}

/** The browser's cookies for an address. */
export class CookieJar extends Context.Service<
  CookieJar,
  {
    /** See {@link selectCookies} for which partitioned cookies are included. */
    collect(
      url: string,
      storeId: string | null,
      partitionKey: PartitionKey | null,
    ): Effect.Effect<ReadonlyArray<Cookie>, BrowserError>;
  }
>()("extension/CookieJar") {
  /** Implementation over `chrome.cookies`. */
  static readonly layer = Layer.succeed(CookieJar, {
    collect: (url, storeId, partitionKey) => {
      const base = { url, ...(storeId === null ? {} : { storeId }) };
      // Without a partition key Chrome returns the unpartitioned cookies, and
      // with one, those of that partition: both are asked for and merged.
      const asked = [
        call(() => chrome.cookies.getAll(base)),
        ...(partitionKey === null
          ? []
          : [call(() => chrome.cookies.getAll({ ...base, partitionKey }))]),
      ];
      return Effect.all(asked).pipe(
        Effect.map((found) => selectCookies(found.flat(), partitionKey)),
      );
    },
  });
}

/** Things only an extension page (the window, the popup, the options page) can do. */
export class ExtensionPage extends Context.Service<
  ExtensionPage,
  {
    readonly userAgent: string;
    readonly openSettings: Effect.Effect<void, BrowserError>;
    /** Opens an address in a new tab, such as the dashboard. */
    openTab(url: string): Effect.Effect<void, BrowserError>;
    /** Makes a reload of this window show the job. */
    showsJob(jobId: string): Effect.Effect<void>;
  }
>()("extension/ExtensionPage") {
  /** Implementation over the running page. */
  static readonly layer = Layer.sync(ExtensionPage, () => ({
    userAgent: navigator.userAgent,
    openSettings: call(() => chrome.runtime.openOptionsPage()),
    openTab: (url) => call(() => chrome.tabs.create({ url })).pipe(Effect.asVoid),
    showsJob: (jobId) =>
      Effect.sync(() => history.replaceState(null, "", `?job=${encodeURIComponent(jobId)}`)),
  }));
}
