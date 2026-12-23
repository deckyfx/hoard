import { version } from "../../package.json" with { type: "json" };

/**
 * This build's version. `package.json` is its only source: the bundler copies it
 * into the executable, and the extension build writes the same value into its
 * manifest, so the two are released with one number.
 */
export const VERSION: string = version;
