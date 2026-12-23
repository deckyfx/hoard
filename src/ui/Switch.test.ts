import { describe, test } from "bun:test";
import { Effect, Schema, type Scope } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { toggleSwitch } from "./Switch.ts";

const Message = UiSchema.TaggedEnum({ Toggled: {} });

/** A labelled switch whose Model holds its state. */
const Sample = Html.component({
  name: "Sample",
  props: Schema.Struct({ disabled: Schema.Boolean }),
  model: Schema.Struct({ on: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ on: false }),
  update: { Toggled: ($) => $.evolve({ on: (on) => !on }) },
  view: (h, model) =>
    h.div.children(
      h.label.attr("for", h.id("wifi")).children("Wi-Fi"),
      h.p.attr("id", h.id("wifi-hint")).children("Joins known networks."),
      toggleSwitch(h, {
        id: h.id("wifi"),
        checked: model.on,
        disabled: h.props.disabled,
        describedBy: h.id("wifi-hint"),
        onChange: Message.Toggled(),
      }),
    ),
});

const run = <E>(program: Effect.Effect<void, E, TestHost.TestHost | Scope.Scope>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHost.layer()), Effect.scoped));

const wifi = HtmlLocator.role("switch", { name: "Wi-Fi" });

describe("toggleSwitch", () => {
  test("is a checkbox announced as a switch, named by its label and described by its hint", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, { disabled: false });
        yield* page.expect(wifi).toHaveAttributes({ type: "checkbox", role: "switch" });
        yield* page.expect(wifi).toHaveAttribute("aria-describedby", /wifi.*hint/);
        // The thumb is drawn, not read.
        yield* page
          .expect(Locator.and(Locator.tag("span"), Locator.attr("aria-hidden", "true")))
          .toExist();
      }),
    ));

  test("turns on and off, its state in `checked`", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, { disabled: false });
        yield* page.expect(wifi).toBeChecked(false);
        yield* page.click(wifi);
        yield* page.expect(wifi).toBeChecked();
        yield* page.click(wifi);
        yield* page.expect(wifi).toBeChecked(false);
      }),
    ));

  test("can be disabled", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, { disabled: true });
        yield* page.expect(wifi).toBeDisabled();
      }),
    ));
});
