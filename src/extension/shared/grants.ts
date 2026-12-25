/** Which features really work: Chrome's grants can be taken back in its own pages. */
import { type Features, NO_FEATURES } from "./featureModel.ts";
import { ALL_SITES } from "./url.ts";

/** Chrome's APIs that are asked for only when a feature needs them. */
export type OptionalApi = "downloads" | "notifications";

/**
 * The features as saved, those off that Chrome no longer grants what they need.
 * What was saved stays as it is, so a later grant brings them back.
 *
 * @param saved - As stored; a version from before a feature was added lacks it.
 */
export const grantedFeatures = async (saved: Partial<Features> | undefined): Promise<Features> => {
  const features = { ...NO_FEATURES, ...saved };
  const [sites, downloads, notifications] = await Promise.all([
    chrome.permissions.contains({ origins: [...ALL_SITES] }),
    chrome.permissions.contains({ permissions: ["downloads"] }),
    chrome.permissions.contains({ permissions: ["notifications"] }),
  ]);
  return {
    ...features,
    streams: features.streams && sites,
    downloads: features.downloads && sites && downloads,
    button: features.button && sites,
    notify: features.notify && notifications,
  };
};
