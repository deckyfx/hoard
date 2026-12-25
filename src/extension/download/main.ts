import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import {
  CookieJar,
  ExtensionPage,
  FeatureStore,
  HostAccess,
  PendingDownloads,
  SettingsStore,
} from "../shared/Browser.ts";
import { HoardClient } from "../shared/HoardClient.ts";
import { DownloadWindow, windowProps } from "./components/DownloadWindow.ts";

/** Entry module of the download window: provides the platform only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(
    DownloadWindow,
    windowProps(window.location.search),
    document.getElementById("root")!,
  ),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      SettingsStore.layer,
      HostAccess.layer,
      PendingDownloads.layer,
      CookieJar.layer,
      ExtensionPage.layer,
      FeatureStore.layer,
      HoardClient.layer,
    ),
  ),
);

Layer.launch(Main).pipe(Effect.runFork);
