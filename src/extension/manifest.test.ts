import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import manifest from "./manifest.json";

/** Paths of every icon the manifest names. */
const iconPaths = (): ReadonlyArray<string> => [
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
];

describe("manifest", () => {
  test("names icons that exist", () => {
    expect(iconPaths().length).toBeGreaterThan(0);
    for (const path of iconPaths()) expect(existsSync(join(import.meta.dir, path))).toBe(true);
  });
});
