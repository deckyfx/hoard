import { describe, expect, test } from "bun:test";

import { EVERY_STATE, job } from "../testing.ts";
import { INITIAL } from "./components/model.ts";
import { DRIFT, drifted, held, shownIn, tickedOf, toggleAll, toggleRow } from "./selection.ts";

describe("toggleRow and toggleAll", () => {
  test("tick once, untick only the one", () => {
    expect(toggleRow([], "a", true)).toEqual(["a"]);
    expect(toggleRow(["a"], "a", true)).toEqual(["a"]);
    expect(toggleRow(["a", "b"], "a", false)).toEqual(["b"]);
  });

  test("the head's box ticks every shown row and keeps others; unticking leaves the rest", () => {
    expect(toggleAll(["x"], ["a", "b"], true)).toEqual(["x", "a", "b"]);
    expect(toggleAll(["x", "a", "b"], ["a", "b"], false)).toEqual(["x"]);
  });
});

describe("shownIn and tickedOf", () => {
  test("the view and the search decide what is shown; only shown rows count as ticked", () => {
    const shown = shownIn(EVERY_STATE, { view: "unfinished" }, "");
    expect(shown.every((one) => one.state !== "done")).toBe(true);
    const named = shownIn(EVERY_STATE, { view: "all" }, "ubuntu");
    expect(named.map((one) => one.id)).toEqual(
      EVERY_STATE.filter((one) => one.fileName?.includes("ubuntu")).map((one) => one.id),
    );
    const ticked = tickedOf(
      named,
      EVERY_STATE.map((one) => one.id),
    );
    expect([...ticked]).toEqual([...named]);
    expect(tickedOf([job({ id: "a" })], ["b"])).toEqual([]);
  });
});

describe("the long press", () => {
  const pressing = { id: "a", token: 3, x: 100, y: 100 };

  test("a finger that drifts more than a few pixels is no hold", () => {
    expect(drifted(pressing, 100 + DRIFT, 100)).toBe(false);
    expect(drifted(pressing, 100 + DRIFT, 100 + 1)).toBe(true);
  });

  test("the press's own timer ticks the card and opens selection mode; an old one does nothing", () => {
    const model = { ...INITIAL, pressing, menuFor: "b", selected: ["c"] };
    expect(held(model, 3)).toEqual({
      ...model,
      pressing: null,
      selecting: true,
      menuFor: null,
      selected: ["c", "a"],
    });
    expect(held(model, 2)).toBe(model);
    expect(held(INITIAL, 3)).toBe(INITIAL);
  });
});
