import { describe, expect, test } from "bun:test";

import { formatBytes, formatDuration, formatEta, formatRelative } from "./format.ts";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

describe("format", () => {
  test("sizes in binary units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(4 * 1024 ** 3)).toBe("4.0 GiB");
  });

  test("durations in their two largest units", () => {
    expect(formatDuration(42, "en")).toBe("42s");
    expect(formatDuration(384, "en")).toBe("6m 24s");
    expect(formatDuration(2 * 3600 + 5 * 60 + 9, "en")).toBe("2h 5m");
  });

  test("time left only when it can be told", () => {
    expect(formatEta(null, 0, 100, "en")).toBeNull();
    expect(formatEta(1000, 0, 0, "en")).toBeNull();
    expect(formatEta(1000, 1000, 10, "en")).toBeNull();
    expect(formatEta(1000, 400, 10, "en")).toBe("1m");
  });

  test("relative times, with a clock a little behind counted as now", () => {
    expect(formatRelative(ago(10), NOW, "en")).toBe("just now");
    expect(formatRelative(ago(-30), NOW, "en")).toBe("just now");
    expect(formatRelative(ago(3 * 60), NOW, "en")).toBe("3 minutes ago");
    expect(formatRelative(ago(2 * 3600), NOW, "en")).toBe("2 hours ago");
    expect(formatRelative(ago(30 * 3600), NOW, "en")).toBe("yesterday");
    expect(formatRelative(ago(400 * 86400), NOW, "en")).toBe("last year");
    expect(formatRelative("not a date", NOW, "en")).toBe("");
  });
});
