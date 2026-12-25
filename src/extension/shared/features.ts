/** The automatic features, as a query for the popup and the settings. */
import { Effect } from "effect";
import { Query } from "effect/ui";

import { FeatureStore } from "./Browser.ts";
import { Features, NO_FEATURES } from "./Settings.ts";

/** Which automatic features are on; all off when Chrome can't say. */
export class GetFeatures extends Query.Service<GetFeatures>()("extension/GetFeatures", {
  args: {},
  success: Features,
  staleTime: "0 seconds",
}) {
  /** Reads {@link FeatureStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* FeatureStore;
      return () => store.load.pipe(Effect.orElseSucceed(() => NO_FEATURES));
    }),
  );
}
