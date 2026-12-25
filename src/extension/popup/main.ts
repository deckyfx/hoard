import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import {
  ActiveTab,
  CaptureSwitch,
  ExtensionPage,
  FeatureStore,
  SettingsStore,
} from "../shared/Browser.ts";
import { HoardClient } from "../shared/HoardClient.ts";
import { Popup } from "./components/Popup.ts";

/** Entry module of the toolbar popup: provides the platform only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(
    Popup,
    { extensionVersion: chrome.runtime.getManifest().version },
    document.getElementById("root")!,
  ),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      SettingsStore.layer,
      CaptureSwitch.layer,
      FeatureStore.layer,
      ActiveTab.layer,
      ExtensionPage.layer,
      HoardClient.layer,
    ),
  ),
);

Layer.launch(Main).pipe(Effect.runFork);
