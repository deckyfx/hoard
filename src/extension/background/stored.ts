/** What the extension's own pages keep in `chrome.storage.local`, checked by them as they write it. */
import type { CaptureRules } from "../../domain/Capture.ts";
import type { Features } from "../shared/featureModel.ts";
import type { FEATURES_KEY, PAUSED_KEY, RULES_KEY, SETTINGS_KEY } from "../shared/keys.ts";

/** The entries the service worker reads. A feature added since is absent. */
export interface Stored {
  readonly [FEATURES_KEY]?: Partial<Features>;
  readonly [PAUSED_KEY]?: boolean;
  readonly [RULES_KEY]?: CaptureRules;
  readonly [SETTINGS_KEY]?: { readonly server: string };
}
