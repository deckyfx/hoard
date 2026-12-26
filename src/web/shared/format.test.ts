import { describe, expect, test } from "bun:test";

import {
  formatAdded,
  formatBytes,
  formatDuration,
  formatEta,
  formatLogTime,
  formatRelative,
  speedParts,
} from "./format.ts";

/**
 * A fixed "now" at noon on a local calendar day, and dates built from local
 * calendar days: the formatter shows the reader's own dates, so the fixtures
 * are the same days in every timezone.
 */
const NOW = new Date(2026, 11, 21, 12).getTime();
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();
const localNoon = (year: number, month: number, day: number) =>
  new Date(year, month, day, 12).toISOString();

describe("format", () => {
  test("sizes in binary units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(4 * 1024 ** 3)).toBe("4.0 GiB");
  });

  test("a log entry's time, to the second", () => {
    const at = new Date(2026, 11, 26, 15, 4, 5).toISOString();
    expect(formatLogTime(at, "en").replaceAll("\u202f", " ")).toBe("Dec 26, 3:04:05 PM");
    expect(formatLogTime("never")).toBe("never");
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

  test("when something was added: short within the day, then the date", () => {
    expect(formatAdded(ago(10), NOW, "en")).toBe("just now");
    expect(formatAdded(ago(120), NOW, "en")).toBe("2 min. ago");
    expect(formatAdded(ago(3 * 3600), NOW, "en")).toBe("3 hr. ago");
    expect(formatAdded(localNoon(2026, 11, 19), NOW, "en")).toBe("Dec 19");
    expect(formatAdded(localNoon(2025, 2, 2), NOW, "en")).toBe("Mar 2, 2025");
  });

  test("a speed split into number and unit", () => {
    expect(speedParts(1536)).toEqual(["1.5", "KiB/s"]);
    expect(speedParts(0)).toEqual(["0", "B/s"]);
  });
});
