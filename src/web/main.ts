import { treaty } from "@elysiajs/eden";
import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import type { App as ServerApp } from "../server/app.ts";
import { ApiClient } from "../client/ApiClient.ts";
import { App } from "./App.ts";

/** Entry module: mounts the UI and provides platform Layers only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(App, {}, document.getElementById("root")!),
).pipe(
  Layer.provide(
    // Same origin as the page, so it works behind a reverse proxy.
    Layer.sync(ApiClient, () => treaty<ServerApp>(window.location.origin)),
  ),
);

Layer.launch(Main).pipe(Effect.runFork);
