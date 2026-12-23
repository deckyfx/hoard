import { describe, expect, test } from "bun:test";

import type { ApiKeyInfo } from "../../domain/ApiKey.ts";
import { activeKey, sortKeys } from "./rules.ts";
import { keepsRunning } from "./views/RevokeDialog.ts";

const key = (id: number, name: string, createdAt: string, revoked = false): ApiKeyInfo => ({
  id,
  name,
  createdAt,
  lastUsedAt: null,
  revokedAt: revoked ? "2026-02-01T00:00:00.000Z" : null,
});

describe("sortKeys", () => {
  test("active keys first, newest first; revoked keys after them", () => {
    const keys = [
      key(1, "old", "2026-01-01T00:00:00.000Z"),
      key(2, "gone", "2026-01-03T00:00:00.000Z", true),
      key(3, "new", "2026-01-02T00:00:00.000Z"),
    ];
    expect(sortKeys(keys).map((one) => one.name)).toEqual(["new", "old", "gone"]);
  });
});

describe("activeKey", () => {
  test("finds the active key of a name; a revoked one of the same name is not it", () => {
    const keys = [key(1, "laptop", "", true), key(2, "laptop", "")];
    expect(activeKey(keys, "laptop")?.id).toBe(2);
    expect(activeKey([key(1, "laptop", "", true)], "laptop")).toBeNull();
    expect(activeKey(keys, null)).toBeNull();
  });
});

describe("keepsRunning", () => {
  test("says what a revoke leaves running, in the right number", () => {
    expect(keepsRunning("laptop", 0)).toBeNull();
    expect(keepsRunning("laptop", 1)).toBe(
      "laptop has 1 unfinished download. It will keep running.",
    );
    expect(keepsRunning("laptop", 3)).toBe(
      "laptop has 3 unfinished downloads. They will keep running.",
    );
  });
});
