import { describe, expect, test } from "bun:test";
import { Effect, Schema, type Scope } from "effect";
import { UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { field, fieldWiring, firstError } from "./form.ts";
import { INPUT } from "./tokens.ts";

const Message = UiSchema.TaggedEnum({ Typed: { value: Schema.String } });

/** A field with a hint and an error, one with a server message, and one that can't be wrong. */
const Sample = Html.component({
  name: "Sample",
  model: Schema.Struct({ value: Schema.String }),
  message: Message,
}).make({
  init: () => ({ value: "" }),
  update: { Typed: ($, { value }) => $.evolve({ value }) },
  view: (h, model) =>
    h.form.children(
      field(h, {
        name: "address",
        label: "Address",
        hint: "Such as https://example.com/file.iso",
        error: model.value === "" ? "Enter an address" : null,
        control: (wiring) =>
          h.input
            .class(INPUT)
            .attrs({ ...wiring, type: "url" })
            .value(model.value)
            .on("input", ({ value }) => Message.Typed({ value })),
      }),
      field(h, {
        name: "key",
        label: "Key",
        error: null,
        invalid: true,
        describedBy: ["server-says"],
        errorRole: "alert",
        control: (wiring) => h.input.attrs({ ...wiring, type: "text" }),
      }),
      field(h, {
        name: "tags",
        id: "plain-tags",
        label: "Tags",
        control: (wiring) => h.input.attrs({ ...wiring, type: "text" }),
      }).children(h.p.children("After the field")),
    ),
});

const run = <E>(program: Effect.Effect<void, E, TestHost.TestHost | Scope.Scope>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHost.layer()), Effect.scoped));

describe("field", () => {
  test("the label names the control, which is described by its hint and its error", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const address = HtmlLocator.label("Address");
        yield* page.expect(address).toHaveAttribute("aria-invalid", "true");
        yield* page
          .expect(address)
          .toHaveAttribute("aria-describedby", /address_19_hint \S*address_19_error$/);
        yield* page.expect(Locator.text("Enter an address")).toExist();
        yield* page.expect(Locator.text("Such as https://example.com/file.iso")).toExist();
        yield* page.type(address, "https://a.example/x.iso");
        yield* page.expect(address).toHaveAttribute("aria-invalid", false);
        // The error's line stays, empty, so screen readers hear the next one appear.
        yield* page
          .expect(address)
          .toHaveAttribute("aria-describedby", /address_19_hint \S*address_19_error$/);
        yield* page.expect(Locator.text("Enter an address")).toBeAbsent();
      }),
    ));

  test("a reason outside the field makes it invalid, and names the server's message too", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const key = HtmlLocator.label("Key");
        yield* page.expect(key).toHaveAttribute("aria-invalid", "true");
        yield* page.expect(key).toHaveAttribute("aria-describedby", /key_19_error server-says$/);
        yield* page.expect(Locator.attr("role", "alert")).toExist();
      }),
    ));

  test("a field that can't be wrong has no error line, keeps its own id and takes more after it", () =>
    run(
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(Sample, {});
        const tags = HtmlLocator.label("Tags");
        yield* page.expect(tags).toHaveAttribute("id", "plain-tags");
        yield* page.expect(tags).toHaveAttribute("aria-describedby", false);
        yield* page.expect(tags).toHaveAttribute("aria-invalid", false);
        yield* page.expect(Locator.text("After the field")).toExist();
      }),
    ));
});

describe("fieldWiring", () => {
  const ids = { id: "f", hintId: "f-hint", errorId: "f-error" };

  test("describes by the hint, then the error, then the rest", () => {
    expect(fieldWiring({ ...ids, hint: "h", error: null, describedBy: ["x"] })).toEqual({
      id: "f",
      "aria-invalid": undefined,
      "aria-describedby": "f-hint f-error x",
    });
  });

  test("an error makes the control invalid; nothing to describe leaves no attribute", () => {
    expect(fieldWiring({ ...ids, error: "Wrong" })["aria-invalid"]).toBe("true");
    expect(fieldWiring({ ...ids, hint: null })["aria-describedby"]).toBeUndefined();
    expect(fieldWiring({ ...ids, error: null, invalid: true })["aria-invalid"]).toBe("true");
  });
});

describe("firstError", () => {
  const Rules = Validation.make(
    { name: { required: "Enter a name", rules: [[(name) => name.length < 3, "Too long"]] } },
    { mode: "onBlur" },
  );

  test("is the first error of an invalid field, and null otherwise", () => {
    const empty = Rules.submit(Rules.init({ name: "" }));
    expect(firstError(Rules.validate(empty).fields.name)).toBe("Enter a name");
    const fine = Rules.submit(Rules.init({ name: "ab" }));
    expect(firstError(Rules.validate(fine).fields.name)).toBeNull();
  });
});
