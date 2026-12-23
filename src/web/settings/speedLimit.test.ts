import { describe, expect, test } from "bun:test";

import { formatLimit, LIMIT_PRESETS, parseLimit, splitLimit } from "./speedLimit.ts";

describe("speed limit words", () => {
  test("formats off, KiB below 1 MiB/s and MiB from there, without trailing zeros", () => {
    expect(formatLimit(null)).toBe("Off");
    expect(formatLimit(64 * 1024)).toBe("64 KiB/s");
    expect(formatLimit(1024 ** 2)).toBe("1 MiB/s");
    expect(formatLimit(1.5 * 1024 ** 2)).toBe("1.5 MiB/s");
    expect(formatLimit(1500)).toBe("1.46 KiB/s");
    expect(LIMIT_PRESETS.map(formatLimit)).toEqual([
      "64 KiB/s",
      "256 KiB/s",
      "1 MiB/s",
      "5 MiB/s",
      "10 MiB/s",
    ]);
  });

  test("splits a limit into the form's number and unit", () => {
    expect(splitLimit(256 * 1024)).toEqual({ amount: "256", unit: "KiB" });
    expect(splitLimit(5 * 1024 ** 2)).toEqual({ amount: "5", unit: "MiB" });
  });
});

describe("parseLimit", () => {
  test("reads whole and decimal numbers, a comma too, in either unit", () => {
    expect(parseLimit("64", "KiB")).toEqual({ ok: true, bytes: 65536 });
    expect(parseLimit(" 1.5 ", "MiB")).toEqual({ ok: true, bytes: 1572864 });
    expect(parseLimit("1,5", "MiB")).toEqual({ ok: true, bytes: 1572864 });
  });

  test("says in plain words what is wrong", () => {
    expect(parseLimit("", "KiB")).toEqual({ ok: false, error: "Enter a speed, such as 1 MiB/s." });
    expect(parseLimit("fast", "KiB")).toEqual({ ok: false, error: "Enter a number, such as 1.5." });
    expect(parseLimit("-1", "KiB")).toEqual({ ok: false, error: "Enter a number, such as 1.5." });
    expect(parseLimit("0.5", "KiB")).toEqual({ ok: false, error: "Use at least 1 KiB/s." });
    expect(parseLimit("10241", "MiB")).toEqual({ ok: false, error: "Use at most 10240 MiB/s." });
    expect(parseLimit("10240", "MiB")).toEqual({ ok: true, bytes: 10 * 1024 ** 3 });
  });
});
