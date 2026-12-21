import { expect, test } from "bun:test";

import { PASSWORD, passwordProblem } from "./Auth.ts";

// The domain is shared with the browser, where Node's `Buffer` does not exist.
test("passwordProblem works without Buffer", () => {
  const saved = globalThis.Buffer;
  try {
    Reflect.set(globalThis, "Buffer", undefined);
    expect(passwordProblem("abcdefgh")).toBeNull();
    expect(passwordProblem("short")).toContain("at least");
    // 600 two-byte characters: under 1024 characters, over 1024 bytes.
    expect(passwordProblem("é".repeat(PASSWORD.maxBytes / 2 + 1))).toContain("at most");
    expect(passwordProblem("é".repeat(PASSWORD.maxBytes / 2))).toBeNull();
  } finally {
    Reflect.set(globalThis, "Buffer", saved);
  }
});
