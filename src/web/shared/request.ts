import { Effect, Option, Schema } from "effect";

import { fromEden } from "../../client/fromEden.ts";
import { ApiError } from "../../domain/ApiError.ts";

/** The parts of an Eden response {@link request} reads. */
interface EdenResponse {
  readonly data: object | string | number | boolean | null;
  readonly error: { readonly value: unknown } | null;
  readonly status: number;
  readonly response?: Response | undefined;
}

/** How the server words a failure: `{ error, detail }`. */
const ErrorBody = Schema.Struct({ error: Schema.String, detail: Schema.String });

/** What a failed call told, for {@link Explain}. */
export interface Refusal {
  /** 0 when nothing answered. */
  readonly status: number;
  /** The server's tag, such as `UrlRefused`; `null` when the body had none. */
  readonly error: string | null;
  /** The server's own words; `null` when the body had none. */
  readonly detail: string | null;
  /** From `Retry-After`; `null` when absent. */
  readonly retryAfterSeconds: number | null;
}

/** Words a refusal for the person using the dashboard; `null` leaves it to {@link plainWords}. */
export type Explain = (refusal: Refusal) => string | null;

/** What any call's failure means, in plain words. */
export const plainWords = (refusal: Refusal): string => {
  switch (refusal.status) {
    case 0:
      return "Can't reach the Hoard server. Check that it is running, then try again.";
    case 401:
      return "Your sign-in has ended. Sign in again.";
    case 403:
      return "The server refused this request: the address in the browser does not match the server's. Behind a proxy, it must pass on the Host header.";
    case 422:
      return "The server did not accept what was entered.";
    case 500:
      return "The server hit an unexpected error. Its log has the details.";
    default:
      return refusal.detail ?? `The server answered ${refusal.status}.`;
  }
};

/**
 * {@link fromEden} that keeps what it drops: the server's `{ error, detail }`
 * and `Retry-After`. The {@link ApiError}'s `reason` is in plain words, from
 * `explain` first, so a view shows it as it is.
 *
 * @param send - Starts the call. It runs once per Effect execution.
 * @param explain - Words for the refusals this call expects.
 */
export const request = <R extends EdenResponse>(
  send: () => PromiseLike<R>,
  explain: Explain = () => null,
): Effect.Effect<NonNullable<R["data"]>, ApiError> =>
  Effect.suspend(() => {
    let body = Option.none<typeof ErrorBody.Type>();
    let retryAfterSeconds: number | null = null;
    return fromEden(async () => {
      const result = await send();
      body = Schema.decodeUnknownOption(ErrorBody)(result.error?.value);
      const retry = Number(result.response?.headers.get("retry-after") ?? Number.NaN);
      retryAfterSeconds = Number.isFinite(retry) ? retry : null;
      return result;
    }).pipe(
      Effect.mapError((error) => {
        const refusal: Refusal = {
          status: error.status,
          error: Option.getOrNull(Option.map(body, (b) => b.error)),
          detail: Option.getOrNull(Option.map(body, (b) => b.detail)),
          retryAfterSeconds,
        };
        return new ApiError({
          status: error.status,
          reason: explain(refusal) ?? plainWords(refusal),
        });
      }),
    );
  });

/** Whether a failure means the sign-in is gone, so the app shows the sign-in form. */
export const isSignedOut = (error: ApiError): boolean => error.status === 401;
