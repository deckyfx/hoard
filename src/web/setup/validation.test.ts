import { describe, expect, test } from "bun:test";
import { Redacted } from "effect";

import { blankKey } from "./components/model.ts";
import { prefilled, SetupKeyValidation, setupKeyOf } from "./validation.ts";

describe("prefilled", () => {
  test("a link's key fills an empty field", () => {
    const filled = prefilled(blankKey, Redacted.make("abc"));
    expect(filled === null ? null : Redacted.value(setupKeyOf(filled))).toBe("abc");
  });

  test("a key the person typed wins, and no key in the link changes nothing", () => {
    const typed = SetupKeyValidation.change("setupKey", Redacted.make("typed"))(blankKey);
    expect(prefilled(typed, Redacted.make("abc"))).toBeNull();
    expect(prefilled(blankKey, null)).toBeNull();
  });
});
