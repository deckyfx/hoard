import { describe, expect, test } from "bun:test";

import {
  pushSample,
  SAMPLES_KEPT,
  sampleWindow,
  SCALE_FLOOR,
  smoothPath,
  sparklinePoints,
} from "./Sparkline.ts";

describe("pushSample", () => {
  test("keeps the newest minute of samples, never below zero", () => {
    let samples: ReadonlyArray<number> = [];
    for (let index = 0; index < SAMPLES_KEPT + 5; index += 1) samples = pushSample(samples, index);
    expect(samples).toHaveLength(SAMPLES_KEPT);
    expect(samples[0]).toBe(5);
    expect(samples.at(-1)).toBe(SAMPLES_KEPT + 4);
    expect(pushSample([], -3)).toEqual([0]);
  });
});

describe("sampleWindow", () => {
  test("pads the start with zeros until a minute of samples exists", () => {
    expect(sampleWindow([7, 9], 5)).toEqual([0, 0, 0, 7, 9]);
    expect(sampleWindow([], 3)).toEqual([0, 0, 0]);
    expect(sampleWindow([1, 2, 3, 4, 5, 6], 4)).toEqual([3, 4, 5, 6]);
  });
});

describe("sparklinePoints", () => {
  test("spans the whole width from the first sample, with a steady step", () => {
    const one = sparklinePoints([100_000], 100, 20, 5);
    const full = sparklinePoints(
      [1, 2, 3, 4, 5].map((n) => n * 100_000),
      100,
      20,
      5,
    );
    for (const points of [one, full]) {
      expect(points.map((point) => point.x)).toEqual([0, 25, 50, 75, 100]);
    }
  });

  test("scales to the window's largest value, top inset 2", () => {
    const points = sparklinePoints([200_000, 400_000], 100, 20, 3);
    // 0 (padding) on the bottom, the peak at the top, half way for half.
    expect(points.map((point) => point.y)).toEqual([18, 10, 2]);
  });

  test("keeps small values low against the floor, rather than filling the box", () => {
    const tiny = sparklinePoints([10, 20], 100, 20, 2);
    expect(tiny.every((point) => point.y > 17.9)).toBe(true);
    const atFloor = sparklinePoints([SCALE_FLOOR], 100, 20, 1);
    expect(atFloor[0]?.y).toBe(2);
  });

  test("lays a quiet minute on the bottom", () => {
    expect(sparklinePoints([0, 0, 0], 60, 20, 3).every((point) => point.y === 18)).toBe(true);
  });
});

describe("smoothPath", () => {
  test("curves through midpoints and ends on the last point", () => {
    expect(
      smoothPath([
        { x: 0, y: 10 },
        { x: 10, y: 0 },
        { x: 20, y: 10 },
      ]),
    ).toBe("M0,10 Q10,0 15,5 L20,10");
    expect(smoothPath([])).toBe("");
  });
});
