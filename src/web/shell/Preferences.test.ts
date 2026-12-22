import { describe, expect, test } from "bun:test";

import {
  DEFAULT_PREFS,
  browserStorage,
  guardedStorage,
  type KeyValues,
  readPrefs,
  STORAGE_KEYS,
  writePrefs,
} from "./Preferences.ts";

/** A `localStorage` over a map. */
const memory = (): KeyValues & { readonly map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
};

describe("preferences", () => {
  test("round-trip through storage", () => {
    const storage = memory();
    writePrefs(storage, { theme: "dark", collapsed: true });
    expect(readPrefs(storage)).toEqual({ theme: "dark", collapsed: true });
  });

  test("the defaults store nothing, so the system keeps deciding", () => {
    const storage = memory();
    writePrefs(storage, { theme: "light", collapsed: true });
    writePrefs(storage, DEFAULT_PREFS);
    expect(storage.map.size).toBe(0);
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
  });

  test("anything unreadable gives the defaults", () => {
    const storage = memory();
    storage.setItem(STORAGE_KEYS.theme, "sepia");
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
    expect(readPrefs(undefined)).toEqual(DEFAULT_PREFS);
    const blocked: KeyValues = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(readPrefs(blocked)).toEqual(DEFAULT_PREFS);
  });

  test("storage that can't be reached gives the defaults, and saving is skipped quietly", () => {
    const denied = guardedStorage(() => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    });
    expect(readPrefs(denied)).toEqual(DEFAULT_PREFS);
    expect(() => writePrefs(denied, { theme: "dark", collapsed: true })).not.toThrow();
  });

  test("a full storage skips the save, and what was stored is still read", () => {
    const storage = memory();
    writePrefs(storage, { theme: "dark", collapsed: false });
    const full = guardedStorage(() => ({
      ...storage,
      setItem: () => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      },
    }));
    expect(() => writePrefs(full, { theme: "light", collapsed: true })).not.toThrow();
    expect(readPrefs(full)).toEqual({ theme: "dark", collapsed: false });
  });

  test("a page whose localStorage throws on access still starts with the defaults", () => {
    // As the entry module runs: `window.localStorage` itself throws where site data is blocked.
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: Object.defineProperty({}, "localStorage", {
        get: () => {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      }),
    });
    try {
      expect(readPrefs(browserStorage())).toEqual(DEFAULT_PREFS);
      expect(() => writePrefs(browserStorage(), { theme: "dark", collapsed: true })).not.toThrow();
    } finally {
      Reflect.deleteProperty(globalThis, "window");
    }
  });
});
