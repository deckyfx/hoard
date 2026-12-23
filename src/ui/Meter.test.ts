import { describe, expect, test } from "bun:test";
import { Effect, Schema, type Scope } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { JobState } from "../domain/Job.ts";
import { clampPercent, fillKey, fillTransform, glides, meter, percentOf } from "./Meter.ts";

const STATES: ReadonlyArray<JobState> = [
  "queued",
  "resolving",
  "downloading",
  "post-processing",
  "done",
  "failed",
  "paused",
  "cancelled",
];

/** One bar, as its props say. */
const Sample = Html.component({
  name: "Sample",
  props: Schema.Struct({ percent: Schema.NullOr(Schema.Finite), state: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.children(
      meter(h, {
        label: "Progress of a.iso",
        percent: h.props.percent,
        state: STATES.find((one) => one === h.props.state) ?? "queued",
        thin: true,
      }),
    ),
});

const run = <E>(program: Effect.Effect<void, E, TestHost.TestHost | Scope.Scope>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHost.layer()), Effect.scoped));

const bar = HtmlLocator.role("progressbar", { name: "Progress of a.iso" });
const fill = Locator.inside(bar, Locator.className("meter-fill"));

describe("meter", () => {
  test("a progressbar with its value, its range and a fill slid by what is left", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, { percent: 25, state: "downloading" });
        yield* page.expect(bar).toHaveAttribute("aria-valuenow", "25");
        yield* page.expect(bar).toHaveAttribute("aria-valuemin", "0");
        yield* page.expect(bar).toHaveAttribute("aria-valuemax", "100");
        yield* page.expect(bar).toHaveAttribute("data-state", "downloading");
        yield* page.expect(bar).toHaveAttribute("class", "meter meter-thin");
        yield* page.expect(fill).toHaveAttribute("style", "transform:translateX(-75%)");
        yield* page.expect(fill).toHaveAttribute("class", "meter-fill meter-glide");
        yield* page.expect(fill).toHaveAttribute("aria-hidden", "true");
      }),
    ));

  test("a running job of unknown size sweeps, with no value", () =>
    run(
      Effect.gen(function* () {
        const moving = yield* HtmlPlay.make(Sample, { percent: null, state: "downloading" });
        yield* moving.expect(bar).toHaveAttribute("aria-valuenow", false);
        yield* moving.expect(bar).toHaveAttribute("data-indeterminate", "");
        yield* moving.expect(fill).toBeAbsent();
      }),
    ));

  test("a job of unknown size that isn't running shows an empty bar", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, { percent: null, state: "queued" });
        yield* page.expect(bar).toHaveAttribute("aria-valuenow", "0");
        yield* page.expect(bar).toHaveAttribute("data-indeterminate", false);
        yield* page.expect(fill).toHaveAttribute("style", "transform:translateX(-100%)");
      }),
    ));

  test("a stopped job's fill holds still, without the glide", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, { percent: 40, state: "paused" });
        yield* page.expect(fill).toHaveAttribute("class", "meter-fill");
        yield* page.expect(bar).toHaveAttribute("data-state", "paused");
      }),
    ));
});

describe("the glide", () => {
  test("only a moving or just finished job glides", () => {
    expect(STATES.filter(glides)).toEqual(["downloading", "post-processing", "done"]);
  });

  test("the fill is drawn afresh between a still and a moving bar, so a restart never runs back", () => {
    expect(fillKey("paused")).not.toBe(fillKey("downloading"));
    expect(fillKey("queued")).not.toBe(fillKey("downloading"));
    expect(fillKey("resolving")).not.toBe(fillKey("downloading"));
    // Within a run, the same fill glides from one value to the next, and on to done.
    expect(fillKey("downloading")).toBe(fillKey("done"));
    expect(fillKey("downloading")).toBe(fillKey("post-processing"));
  });
});

describe("values", () => {
  test("percent done: whole numbers, capped, 100 when done, null when the size is unknown", () => {
    expect(percentOf({ state: "downloading", sizeBytes: 400, doneBytes: 100 })).toBe(25);
    expect(percentOf({ state: "downloading", sizeBytes: 3, doneBytes: 2 })).toBe(66);
    expect(percentOf({ state: "downloading", sizeBytes: 10, doneBytes: 20 })).toBe(100);
    expect(percentOf({ state: "done", sizeBytes: null, doneBytes: 0 })).toBe(100);
    expect(percentOf({ state: "downloading", sizeBytes: null, doneBytes: 5 })).toBeNull();
    expect(percentOf({ state: "queued", sizeBytes: 0, doneBytes: 0 })).toBeNull();
  });

  test("the fill's place stays on the track", () => {
    expect(fillTransform(25)).toBe("translateX(-75%)");
    expect(fillTransform(100)).toBe("translateX(0%)");
    expect(fillTransform(140)).toBe("translateX(0%)");
    expect(fillTransform(-5)).toBe("translateX(-100%)");
    expect(clampPercent(Number.NaN)).toBe(0);
  });
});
