import { Schema } from "effect";

/** What the server reports about itself. Needs no sign-in. */
export const Health = Schema.Struct({
  status: Schema.Literal("ok"),
  name: Schema.String,
  /** The server's version, such as `0.1.0`, from its `package.json`. */
  version: Schema.String,
});

/** Decoded form of {@link Health}. */
export type Health = typeof Health.Type;
