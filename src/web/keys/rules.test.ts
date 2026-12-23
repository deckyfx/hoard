import { describe, expect, test } from "bun:test";

import type { ApiKeyInfo } from "../../domain/ApiKey.ts";
import { findKey, sortKeys } from "./rules.ts";
import { keepsRunning } from "./views/DeleteDialog.ts";

const key = (id: number, name: string, createdAt: string): ApiKeyInfo => ({
  id,
  name,
  createdAt,
  lastUsedAt: null,
});

describe("sortKeys", () => {
  test("newest first", () => {
    const keys = [
      key(1, "old", "2026-01-01T00:00:00.000Z"),
      key(2, "newest", "2026-01-03T00:00:00.000Z"),
      key(3, "new", "2026-01-02T00:00:00.000Z"),
    ];
    expect(sortKeys(keys).map((one) => one.name)).toEqual(["newest", "new", "old"]);
  });
});

describe("findKey", () => {
  test("finds the key of a name, or nothing", () => {
    const keys = [key(1, "laptop", ""), key(2, "phone", "")];
    expect(findKey(keys, "phone")?.id).toBe(2);
    expect(findKey(keys, "desktop")).toBeNull();
    expect(findKey(keys, null)).toBeNull();
  });
});

describe("keepsRunning", () => {
  test("says what a delete leaves running, in the right number", () => {
    expect(keepsRunning("laptop", 0)).toBeNull();
    expect(keepsRunning("laptop", 1)).toBe(
      "laptop has 1 unfinished download. It will keep running.",
    );
    expect(keepsRunning("laptop", 3)).toBe(
      "laptop has 3 unfinished downloads. They will keep running.",
    );
  });
});
