import { Schema } from "effect";

/** A call to the Hoard API that failed. `status` is 0 when no response arrived. */
export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()(
  "ApiError",
  {
    status: Schema.Finite,
    reason: Schema.String,
  },
) {}
