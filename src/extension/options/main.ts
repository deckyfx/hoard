import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import { HostAccess, SettingsStore } from "../shared/Browser.ts";
import { HoardClient } from "../shared/HoardClient.ts";
import { OptionsPage } from "./components/OptionsPage.ts";

/** Entry module of the options page: provides the platform only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(OptionsPage, {}, document.getElementById("root")!),
).pipe(Layer.provide(Layer.mergeAll(SettingsStore.layer, HostAccess.layer, HoardClient.layer)));

Layer.launch(Main).pipe(Effect.runFork);
