import { expect, test } from "bun:test";

import { formatBytes, formatEta, formatSpeed } from "./format.ts";

test("sizes and speeds use binary units", () => {
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(1023)).toBe("1023 B");
  expect(formatBytes(1536)).toBe("1.5 KiB");
  expect(formatSpeed(3 * 1024 * 1024)).toBe("3.0 MiB/s");
});

test("time left needs a size and a moving transfer", () => {
  expect(formatEta(null, 0, 10)).toBeNull();
  expect(formatEta(100, 0, 0)).toBeNull();
  expect(formatEta(100, 100, 10)).toBeNull();
  expect(formatEta(100, 0, 10)).toBe("10 s");
  expect(formatEta(1000, 0, 10)).toBe("1 min 40 s");
  expect(formatEta(100_000, 0, 10)).toBe("2 h 46 min");
});
