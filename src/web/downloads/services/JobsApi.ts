import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { Job } from "../../../domain/Job.ts";
import { type Explain, request } from "../../shared/request.ts";

/** A change of state the user can ask for. */
export type JobAction = "pause" | "resume" | "cancel";

/** What a new download from the dashboard carries. */
export interface NewJob {
  readonly url: string;
  /** Blank lets the server pick the name. */
  readonly fileName: string;
}

/** What a refused download means. */
const explainCreate: Explain = ({ status, error, detail }) => {
  if (error === "UrlRefused" && detail !== null) {
    return detail.endsWith("private or local address")
      ? `${detail}. Hoard only downloads from the public internet, unless the server's ALLOWED_HOSTS lists the host.`
      : `${detail}.`;
  }
  if (status === 422) {
    return "That address or file name can't be used. The address must start with http:// or https://, and the file name must be at most 255 characters.";
  }
  return null;
};

/** What a refused pause, resume or cancel means. */
const explainControl: Explain = ({ status, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The list shows its state now.`;
  if (status === 404) return "That download is gone from the server.";
  return null;
};

/** The server's job routes, for the signed-in admin. */
export class JobsApi extends Context.Service<
  JobsApi,
  {
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<Job>, ApiError>;
    create(input: NewJob): Effect.Effect<Job, ApiError>;
    control(id: string, action: JobAction): Effect.Effect<Job, ApiError>;
  }
>()("hoard/web/JobsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    JobsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.jobs.get()),
        create: ({ url, fileName }) => {
          const name = fileName.trim();
          return request(
            () =>
              client.api.jobs.post({
                url: url.trim(),
                tags: [],
                cookies: [],
                ...(name === "" ? {} : { fileName: name }),
              }),
            explainCreate,
          );
        },
        control: (id, action) =>
          request(() => client.api.jobs({ id })[action].post(), explainControl),
      };
    }),
  );
}
