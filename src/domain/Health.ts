import { Schema } from "effect";

/** What the server reports about itself. */
export const Health = Schema.Struct({
  status: Schema.Literal("ok"),
  name: Schema.String,
});

/** Decoded form of {@link Health}. */
export type Health = typeof Health.Type;
