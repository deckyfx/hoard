import { Schema } from "effect";

/**
 * A call to the Hoard API that failed. `status` is 0 when no readable response
 * arrived: none at all, or a body that could not be parsed.
 */
export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()(
  "ApiError",
  {
    status: Schema.Finite,
    reason: Schema.String,
  },
) {}
