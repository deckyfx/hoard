import { describe, expect, test } from "bun:test";

import { compareVersions, versionNote } from "./versions.ts";

describe("versions", () => {
  test("are ordered by major, minor and patch, numerically", () => {
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("v0.1.0", "0.1")).toBe(0);
    expect(compareVersions("0.1.0", "0.2.0")).toBeLessThan(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
  });

  test("a difference names the one to update, the older", () => {
    expect(versionNote("0.1.0", "0.1.0")).toBeNull();
    expect(versionNote("0.1.0", "0.2.0")).toBe(
      "The extension is 0.1.0, the server 0.2.0: update the extension.",
    );
    expect(versionNote("0.3.0", "0.2.0")).toBe(
      "The extension is 0.3.0, the server 0.2.0: update the server.",
    );
  });
});
