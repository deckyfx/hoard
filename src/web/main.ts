import { treaty } from "@elysiajs/eden";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import type { App as ServerApp } from "../server/app.ts";
import { ApiClient } from "../client/ApiClient.ts";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";
import { Clipboard } from "./shared/CopyButton.ts";
import { installFocusgroupFallback } from "./shared/focusgroup.ts";
import { applyTheme, browserStorage, Preferences, readPrefs } from "./shell/Preferences.ts";
import { ServerAddress } from "./setup/services/SetupApi.ts";

/** The stored choices, read before the first paint so the sidebar and theme don't flash. */
// Guarded: reaching `localStorage` throws where site data is blocked, and the app must still mount.
const prefs = readPrefs(browserStorage());
applyTheme(document, prefs.theme);
installFocusgroupFallback(document);

/** Entry module: mounts the UI and provides platform Layers only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(
    App,
    Effect.map(Router.props(AppRoute), ({ route }) => ({ route, prefs })),
    document.getElementById("root")!,
  ),
).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    // Same origin as the page, so it works behind a reverse proxy, and the
    // browser sends the session cookie and `Origin` by itself. Dates stay the
    // strings the domain expects.
    Layer.sync(ApiClient, () => treaty<ServerApp>(window.location.origin, { parseDate: false })),
    Clipboard.layerBrowser,
    Preferences.layerBrowser,
    ServerAddress.layerBrowser,
  ]),
);

Layer.launch(Main).pipe(Effect.runFork);
