import { describe, expect, test } from "bun:test";
import { Effect, Schema, type Scope } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { button } from "./IconButton.ts";

const Message = UiSchema.TaggedEnum({ Clicked: { which: Schema.String } });

/** One button of each kind, a busy one and a toggle. */
const Sample = Html.component({
  name: "Sample",
  model: Schema.Struct({ clicked: Schema.Array(Schema.String) }),
  message: Message,
}).make({
  init: () => ({ clicked: [] }),
  update: { Clicked: ($, { which }) => $.evolve({ clicked: (all) => [...all, which] }) },
  view: (h, model) =>
    h.div.children(
      button(h, {
        kind: "icon",
        label: "Pause ubuntu.iso",
        icon: "pause",
        onClick: Message.Clicked({ which: "pause" }),
      }),
      button(h, {
        kind: "icon-text",
        tone: "primary",
        label: "Add download",
        icon: "add",
        onClick: Message.Clicked({ which: "add" }),
      }),
      button(h, { kind: "text", label: "Keep key", onClick: Message.Clicked({ which: "keep" }) }),
      button(h, {
        kind: "icon-text",
        label: "Sign in",
        busyLabel: "Signing in…",
        icon: "signIn",
        busy: true,
      }),
      button(h, {
        kind: "icon",
        label: "Show password",
        icon: "show",
        pressed: model.clicked.includes("toggle"),
        onClick: Message.Clicked({ which: "toggle" }),
      }),
    ),
});

/** Runs a Play on a fresh test host. */
const run = <E>(program: Effect.Effect<void, E, TestHost.TestHost | Scope.Scope>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHost.layer()), Effect.scoped));

describe("button", () => {
  test("an icon button is named by its label, which is also its tooltip", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const pause = HtmlLocator.role("button", { name: "Pause ubuntu.iso" });
        yield* page.expect(pause).toHaveAttribute("title", "Pause ubuntu.iso");
        yield* page
          .expect(Locator.inside(pause, Locator.tag("svg")))
          .toHaveAttribute("aria-hidden", "true");
        yield* page.click(pause);
        expect(page.root.model()?.clicked).toEqual(["pause"]);
      }),
    ));

  test("icon-and-text and text buttons are named by their text, with no tooltip", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const add = HtmlLocator.role("button", { name: "Add download" });
        yield* page.expect(add).toHaveAttribute("title", false);
        yield* page.expect(Locator.inside(add, Locator.tag("svg"))).toExist();
        const keep = HtmlLocator.role("button", { name: "Keep key" });
        yield* page.expect(Locator.inside(keep, Locator.tag("svg"))).toBeAbsent();
        yield* page.click(keep);
        expect(page.root.model()?.clicked).toEqual(["keep"]);
      }),
    ));

  test("a busy button waits, with its busy text", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const busy = HtmlLocator.role("button", { name: "Signing in…" });
        yield* page.expect(busy).toBeDisabled();
        yield* page.expect(busy).toHaveAttribute("aria-busy", "true");
      }),
    ));

  test("a toggle says whether it is pressed", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const toggle = HtmlLocator.role("button", { name: "Show password" });
        yield* page.expect(toggle).toHaveAttribute("aria-pressed", "false");
        yield* page.click(toggle);
        yield* page.expect(toggle).toHaveAttribute("aria-pressed", "true");
      }),
    ));
});
