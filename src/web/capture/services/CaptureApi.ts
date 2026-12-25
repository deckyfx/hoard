import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { CaptureRules } from "../../../domain/Capture.ts";
import { type Explain, request } from "../../shared/request.ts";

/** What a refused change means: the server's words for what is wrong. */
const explain: Explain = ({ status, detail }) =>
  status === 422 && detail !== null ? `${detail}.` : null;

/** The server's capture rules, for the signed-in admin. */
export class CaptureApi extends Context.Service<
  CaptureApi,
  {
    readonly get: Effect.Effect<CaptureRules, ApiError>;
    /** Replaces them, and answers them as they are kept. */
    save(rules: CaptureRules): Effect.Effect<CaptureRules, ApiError>;
  }
>()("hoard/web/CaptureApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    CaptureApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        get: request(() => client.api.capture.get()),
        save: (rules) => request(() => client.api.capture.put(wireRules(rules)), explain),
      };
    }),
  );
}

/** The rules as a request body takes them: their lists not read-only. */
const wireRules = (rules: CaptureRules) => ({
  fileTypes: [...rules.fileTypes],
  mimeTypes: [...rules.mimeTypes],
  minimumKB: rules.minimumKB,
  neverSites: [...rules.neverSites],
  pageSites: [...rules.pageSites],
});
