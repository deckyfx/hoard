/**
 * The wizard's rules: what each step's form accepts, the same rules the
 * server applies, and the key a link may carry. Pure, so the steps and the
 * tests share them.
 */
import { Equal, Redacted, Schema } from "effect";
import { Validation } from "effect/ui";

import { PASSWORD, usernameProblem } from "../../domain/Auth.ts";

/** A secret typed into a field: the setup key or a password. */
export const Secret = Schema.Redacted(Schema.String);

/** Rules of the setup key step. */
export const SetupKeyValidation = Validation.make(
  { setupKey: { value: Secret, required: "Paste the setup key" } },
  { mode: "onBlur" },
);

/** Rules of the account step; the server applies the same ones. */
export const AccountValidation = Validation.make(
  {
    username: {
      required: "Choose a username",
      rules: [
        [
          (username) => usernameProblem(username.trim()) === null,
          "Use letters, digits, dots, dashes or underscores, starting with a letter or digit, at most 64 characters",
        ],
      ],
    },
    password: {
      value: Secret,
      required: "Choose a password",
      rules: [
        [
          (password) => [...Redacted.value(password)].length >= PASSWORD.minLength,
          `Use at least ${PASSWORD.minLength} characters`,
        ],
        [
          (password) =>
            new TextEncoder().encode(Redacted.value(password)).length <= PASSWORD.maxBytes,
          `Use at most ${PASSWORD.maxBytes} bytes`,
        ],
      ],
    },
    confirm: {
      value: Secret,
      required: "Repeat the password",
      rules: [
        [(confirm, values) => Equal.equals(confirm, values.password), "The passwords do not match"],
      ],
    },
  },
  { mode: "onBlur" },
);

/** The fields of the account step. */
export const AccountField = Schema.Literals(["username", "password", "confirm"]);

/** The key in an address fragment such as `#key=abc`, or `null`. */
export const keyFromFragment = (hash: string): string | null => {
  const key = new URLSearchParams(hash.replace(/^#/, "")).get("key");
  return key === null || key === "" ? null : key;
};

/** Nothing typed, for a secret field. */
export const emptySecret = Redacted.make("");

/** The setup key in its form, as typed or prefilled. */
export const setupKeyOf = (form: typeof SetupKeyValidation.State.Type): Redacted.Redacted<string> =>
  SetupKeyValidation.validate(form).fields.setupKey.value;

/**
 * The key form filled from a link's key, or `null` to leave it: a key the
 * person typed already wins.
 */
export const prefilled = (
  form: typeof SetupKeyValidation.State.Type,
  setupKey: Redacted.Redacted<string> | null,
): typeof SetupKeyValidation.State.Type | null =>
  setupKey !== null && Redacted.value(setupKeyOf(form)) === ""
    ? SetupKeyValidation.change("setupKey", setupKey)(form)
    : null;
