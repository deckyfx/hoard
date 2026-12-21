import { describe, expect, test } from "bun:test";

import { parseReadout } from "./aria2.ts";

describe("parseReadout", () => {
  test("reads size, progress and speed", () => {
    expect(parseReadout("[#2089b0 400000B/33000000B(1%) CN:1 DL:115000B ETA:4m51s]")).toEqual({
      doneBytes: 400_000,
      sizeBytes: 33_000_000,
      speedBps: 115_000,
    });
  });

  test("treats an unknown size as null", () => {
    expect(parseReadout("[#2089b0 100B/0B CN:1 DL:0B]")).toEqual({
      doneBytes: 100,
      sizeBytes: null,
      speedBps: 0,
    });
  });

  test("ignores other output and the empty first line", () => {
    expect(parseReadout("[#2089b0 0B/0B CN:1 DL:0B]")).toBeNull();
    expect(parseReadout("FILE: /downloads/[#1 2B/3B].bin")).toBeNull();
    expect(parseReadout("----------")).toBeNull();
  });
});
