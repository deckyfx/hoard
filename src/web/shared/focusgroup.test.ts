import { describe, expect, test } from "bun:test";

import { tabStop } from "./focusgroup.ts";

const control = (reachable: boolean, holds = false) => ({ reachable, holds });

describe("a toolbar's tab stop", () => {
  test("stays with the control that held it while Tab can reach it", () => {
    expect(tabStop([control(true), control(true, true), control(true)])).toBe(1);
  });

  test("an aria-disabled control is still reachable, so it keeps the stop", () => {
    // aria-disabled buttons are left focusable on purpose: they are passed in as reachable.
    expect(tabStop([control(true), control(true, true)])).toBe(1);
  });

  test("moves to the first reachable control when the holder is disabled or hidden", () => {
    expect(tabStop([control(true), control(false, true), control(true)])).toBe(0);
    expect(tabStop([control(false), control(false, true), control(true)])).toBe(2);
  });

  test("moves to the first reachable control when the holder was removed", () => {
    // A removed control is not among the candidates: nothing holds the stop.
    expect(tabStop([control(false), control(true), control(true)])).toBe(1);
  });

  test("is none when nothing can be reached", () => {
    expect(tabStop([control(false), control(false, true)])).toBe(-1);
    expect(tabStop([])).toBe(-1);
  });
});
