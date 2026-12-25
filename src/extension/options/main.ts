import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import {
  ExtensionPage,
  FeatureStore,
  HostAccess,
  RulesStore,
  SettingsStore,
} from "../shared/Browser.ts";
import { HoardClient } from "../shared/HoardClient.ts";
import { OptionsPage } from "./components/OptionsPage.ts";

/** Entry module of the options page: provides the platform only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(
    OptionsPage,
    { extensionVersion: chrome.runtime.getManifest().version },
    document.getElementById("root")!,
  ),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      SettingsStore.layer,
      FeatureStore.layer,
      RulesStore.layer,
      HostAccess.layer,
      ExtensionPage.layer,
      HoardClient.layer,
    ),
  ),
);

Layer.launch(Main).pipe(Effect.runFork);
