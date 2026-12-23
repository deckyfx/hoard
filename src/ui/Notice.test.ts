import { describe, expect, test } from "bun:test";
import { Effect, Schema, type Scope } from "effect";
import { Html } from "effect/ui/html";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { announcedAs, liveRegion, Notice, NOTICE_TONE } from "./Notice.ts";
import { FAILURE, SUCCESS, WARNING } from "./tokens.ts";

/** One notice of each kind of announcement. */
const Sample = Html.component({
  name: "Sample",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.children(
      Notice(h, "warning").children("Standing warning"),
      Notice(h, "danger", { announce: true, className: "mt-4" }).children("It failed"),
      Notice(h, "success", { announce: true }).children("Saved"),
      Notice(h, "warning", { announce: "status" }).children("Out of date"),
      liveRegion(h, "alert").children(null),
    ),
});

const run = <E>(program: Effect.Effect<void, E, TestHost.TestHost | Scope.Scope>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHost.layer()), Effect.scoped));

/** The notice whose text is `text`. */
const notice = (text: string) => Locator.and(Locator.tag("p"), Locator.text(text));

describe("Notice", () => {
  test("a failure interrupts, news waits, and a standing notice says nothing", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        yield* page.expect(notice("Standing warning")).toHaveAttribute("role", false);
        yield* page.expect(notice("It failed")).toHaveAttribute("role", "alert");
        yield* page.expect(notice("Saved")).toHaveAttribute("role", "status");
        yield* page.expect(notice("Out of date")).toHaveAttribute("role", "status");
        yield* page.expect(notice("It failed")).toHaveAttribute("class", `mt-4 ${FAILURE}`);
        yield* page.expect(notice("Standing warning")).toHaveAttribute("class", WARNING);
      }),
    ));

  test("a live region is in the page while empty", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        yield* page
          .expect(Locator.and(Locator.tag("div"), Locator.attr("role", "alert")))
          .toExist();
      }),
    ));

  test("each tone has its colours, and only danger interrupts", () => {
    expect(NOTICE_TONE.success).toBe(SUCCESS);
    expect(NOTICE_TONE.danger).toBe(FAILURE);
    expect(announcedAs("danger")).toBe("alert");
    for (const tone of ["info", "success", "warning"] as const) {
      expect(announcedAs(tone)).toBe("status");
    }
  });
});
