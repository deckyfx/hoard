import { treaty } from "@elysiajs/eden";
import { describe, test } from "bun:test";
import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { createApp } from "../server/app.ts";
import { testRuntime } from "../server/testing.ts";
import { ApiClient } from "../client/ApiClient.ts";
import { App } from "./App.ts";

/** Eden over the real server app, in memory. */
const TestApi = Layer.sync(ApiClient, () => treaty(createApp(testRuntime())));

describe("App", () => {
  test("shows that the server is up", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, {});
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Server is up.");
    }).pipe(
      Effect.provide(TestApi.pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped,
      Effect.runPromise,
    ));
});
