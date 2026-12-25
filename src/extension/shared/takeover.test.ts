import { describe, expect, test } from "bun:test";

import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { NO_FEATURES } from "./featureModel.ts";
import { type ChromeDownload, type TakeoverContext, takenOver } from "./takeover.ts";

const NOW = 1_000_000;
const ASKED = "https://files.example/get?id=1";
const SIGNED = "https://cdn.example/film.mkv?signature=abc";

const item = (more: Partial<ChromeDownload> = {}): ChromeDownload => ({
  url: ASKED,
  finalUrl: SIGNED,
  referrer: "https://example.com/",
  filename: "film.mkv",
  mime: "video/x-matroska",
  totalBytes: 1000,
  ...more,
});

const context = (more: Partial<TakeoverContext> = {}): TakeoverContext => ({
  features: { ...NO_FEATURES, downloads: true },
  rules: DEFAULT_CAPTURE_RULES,
  server: "http://hoard.example:5050/base",
  notGet: new Set(),
  click: null,
  now: NOW,
  ...more,
});

describe("takenOver", () => {
  test("takes what the rules catch, by the address asked for", () => {
    expect(takenOver(item(), context())).toBe(ASKED);
    expect(takenOver(item({ finalUrl: "" }), context())).toBe(ASKED);
    expect(takenOver(item({ filename: "notes.txt", mime: "text/plain" }), context())).toBeNull();
    // Several dots before the ending are no matter; a name that is only an ending has none.
    expect(takenOver(item({ filename: "a..zip", mime: "" }), context())).toBe(ASKED);
    expect(takenOver(item({ filename: ".zip", mime: "" }), context())).toBeNull();
    expect(takenOver(item(), context({ features: NO_FEATURES }))).toBeNull();
  });

  test("leaves what an extension started, what is no web address, and Hoard's own files", () => {
    expect(takenOver(item({ byExtensionId: "abc" }), context())).toBeNull();
    const blob = "blob:https://example.com/1";
    expect(takenOver(item({ url: blob, finalUrl: blob }), context())).toBeNull();
    const own = "http://hoard.example:5050/base/api/jobs/1/file";
    expect(takenOver(item({ url: own, finalUrl: own }), context())).toBeNull();
    // Another service on the same machine is not Hoard.
    const other = "http://hoard.example:8080/film.mkv";
    expect(takenOver(item({ url: other, finalUrl: other }), context())).toBe(other);
  });

  test("leaves a form's answer, but takes the plain address a form led to", () => {
    expect(takenOver(item({ finalUrl: ASKED }), context({ notGet: new Set([ASKED]) }))).toBeNull();
    expect(takenOver(item(), context({ notGet: new Set([ASKED]) }))).toBe(SIGNED);
    expect(takenOver(item(), context({ notGet: new Set([ASKED, SIGNED]) }))).toBeNull();
  });

  test("a held bypass key leaves it to Chrome, for a click just made", () => {
    const click = { keys: ["alt"], at: NOW - 500 };
    expect(takenOver(item(), context({ click }))).toBeNull();
    expect(takenOver(item(), context({ click: { ...click, at: NOW - 60_000 } }))).toBe(ASKED);
    expect(takenOver(item(), context({ click: { ...click, keys: ["ctrl"] } }))).toBe(ASKED);
    const none = { ...NO_FEATURES, downloads: true, bypassKey: "none" } as const;
    expect(takenOver(item(), context({ click, features: none }))).toBe(ASKED);
  });

  test("only with the key: the other way round", () => {
    const features = { ...NO_FEATURES, downloads: true, onlyWithKey: true };
    expect(takenOver(item(), context({ features }))).toBeNull();
    const click = { keys: ["alt"], at: NOW };
    expect(takenOver(item(), context({ features, click }))).toBe(ASKED);
  });
});
