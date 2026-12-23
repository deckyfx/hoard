import { describe, expect, test } from "bun:test";
import { Effect, Schema, type Scope } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { confirmDialog, modalDialog } from "./Dialog.ts";

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Confirmed: {},
  ToggledFiles: { checked: Schema.Boolean },
});

/** A question with a checkbox in its body, and a dialog only its own button ends. */
const Sample = Html.component({
  name: "Sample",
  model: Schema.Struct({
    open: Schema.Boolean,
    confirmed: Schema.Boolean,
    files: Schema.Boolean,
  }),
  message: Message,
}).make({
  init: () => ({ open: false, confirmed: false, files: false }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Closed: ($) => $.evolve({ open: false }),
    Confirmed: ($) => $.evolve({ open: false, confirmed: true }),
    ToggledFiles: ($, { checked }) => $.evolve({ files: checked }),
  },
  view: (h, model) =>
    h.div.children(
      h.button.on("click", Message.Opened()).children("Remove"),
      confirmDialog(h, {
        titleId: h.id("remove-title"),
        title: "Remove 3 jobs?",
        open: model.open,
        confirm: { label: "Remove jobs", icon: "cancel", onClick: Message.Confirmed() },
        keep: "Keep them",
        onClose: Message.Closed(),
        body: [
          h.p.key("text").children("They leave the list."),
          h.label.key("files").children(
            h.input
              .attrs({ type: "checkbox" })
              .checked(model.files)
              .on("change", ({ checked }) => Message.ToggledFiles({ checked })),
            "Also delete the files",
          ),
        ],
      }),
      modalDialog(h, {
        titleId: h.id("secret-title"),
        title: "Key ready",
        open: false,
        onClose: null,
        describedBy: h.id("secret-note"),
        className: "secret",
      }).children(h.p.attr("id", h.id("secret-note")).children("Copy it now")),
    ),
});

/** The text under a node of the test host. */
const textOf = (node: TestHost.TestNode): string =>
  node._tag === "Text" ? node.text : node.children.map(textOf).join("");

const run = <E>(program: Effect.Effect<void, E, TestHost.TestHost | Scope.Scope>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHost.layer()), Effect.scoped));

const question = HtmlLocator.role("dialog", { name: "Remove 3 jobs?" });
const inQuestion = (name: string) => Locator.inside(question, HtmlLocator.role("button", { name }));

describe("confirmDialog", () => {
  test("names itself by its title; the safe answer has the focus and comes last", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        yield* page.click(HtmlLocator.role("button", { name: "Remove" }));
        yield* page.expect(question).toExist();
        yield* page.expect(inQuestion("Keep them")).toHaveAttribute("autofocus", "");
        yield* page.expect(inQuestion("Remove jobs")).toHaveAttribute("autofocus", false);
        yield* page.expect(inQuestion("Close")).toExist();
        // The going-ahead answer first, so the safe one never moves under the pointer.
        const texts = Locator.all(
          page.root.container,
          Locator.inside(question, Locator.tag("button")),
        ).map(textOf);
        expect(texts.slice(-2)).toEqual(["Remove jobs", "Keep them"]);
      }),
    ));

  test("its body takes a checkbox; Keep closes without going ahead, the other answer goes ahead", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        yield* page.click(HtmlLocator.role("button", { name: "Remove" }));
        const files = HtmlLocator.role("checkbox", { name: "Also delete the files" });
        yield* page.expect(files).toBeChecked(false);
        yield* page.click(files);
        expect(page.root.model()?.files).toBe(true);
        yield* page.click(inQuestion("Keep them"));
        expect(page.root.model()?.open).toBe(false);
        expect(page.root.model()?.confirmed).toBe(false);
        yield* page.click(HtmlLocator.role("button", { name: "Remove" }));
        yield* page.click(inQuestion("Remove jobs"));
        expect(page.root.model()?.confirmed).toBe(true);
      }),
    ));
});

describe("modalDialog", () => {
  test("without a way to close, it has no Close button; it is described and classed as asked", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const secret = Locator.and(Locator.tag("dialog"), Locator.className("secret"));
        yield* page.expect(secret).toHaveAttribute("class", "app secret");
        yield* page.expect(secret).toHaveAttribute("aria-describedby", /secret_19_note$/);
        yield* page
          .expect(Locator.inside(secret, HtmlLocator.role("button", { name: "Close" })))
          .toBeAbsent();
      }),
    ));
});
