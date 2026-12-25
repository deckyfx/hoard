/** The automatic features and the capture rules, as queries for the popup and the settings. */
import { Effect } from "effect";
import { Query } from "effect/ui";

import { CaptureRules } from "../../domain/Capture.ts";
import { BrowserError, FeatureStore, RulesStore } from "./Browser.ts";
import { Features } from "./Settings.ts";

/** Which automatic features are on. It fails when Chrome can't say, so nobody saves over them. */
export class GetFeatures extends Query.Service<GetFeatures>()("extension/GetFeatures", {
  args: {},
  success: Features,
  error: BrowserError,
  staleTime: "0 seconds",
}) {
  /** Reads {@link FeatureStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* FeatureStore;
      return () => store.load;
    }),
  );
}

/** The capture rules this browser applies. */
export class GetRules extends Query.Service<GetRules>()("extension/GetRules", {
  args: {},
  success: CaptureRules,
  error: BrowserError,
  staleTime: "0 seconds",
}) {
  /** Reads {@link RulesStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* RulesStore;
      return () => store.load;
    }),
  );
}
