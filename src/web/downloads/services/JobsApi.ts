import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import {
  type Job,
  type JobLogEntry,
  type JobEngine,
  type Media,
  type RemovedJob,
  wireMedia,
} from "../../../domain/Job.ts";
import type { Resolved } from "../../../domain/Resolve.ts";
import { type Explain, request } from "../../shared/request.ts";

/** A change of state that runs at once: pause or resume. */
export type RunAction = "pause" | "resume";

/** What a new download from the dashboard carries. */
export interface NewJob {
  readonly url: string;
  /** Blank lets the server pick the name. */
  readonly fileName: string;
  /** A category's id, or `null` to leave it to the server. */
  readonly category: string | null;
  readonly engine: JobEngine;
  /** What a streaming download takes; `null` for a direct file. */
  readonly media: Media | null;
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

/** What a refused lookup means: the server's words for a refused address or page. */
const explainResolve: Explain = ({ status, error, detail }) => {
  if (error === "UrlRefused" && detail !== null)
    return explainCreate({ status, error, detail, retryAfterSeconds: null });
  if (error === "LookupFailed" && detail !== null) return `${detail}.`.replace(/\.\.$/, ".");
  if (status === 429) return "Hoard is looking other addresses up. Try again in a moment.";
  return null;
};

/** What a refused pause, resume or move means. */
const explainControl: Explain = ({ status, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The list shows its state now.`;
  if (status === 404) return "That download is gone from the server.";
  return null;
};

/** What a refused change of category means. A 409 is a file that could not go along: nothing changed. */
const explainCategory: Explain = ({ status, error, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The download keeps its category.`;
  if (error === "CategoryNotFound") return "That category is deleted already. Pick another one.";
  if (status === 404) return "That download is gone from the server.";
  return null;
};

/** What a refused removal means. A 409 is a file Hoard may not delete: nothing changed. */
const explainRemove: Explain = ({ status, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The download stays in the list.`;
  if (status === 404) return "That download is gone from the server already.";
  return null;
};

/** The server's job routes, for the signed-in admin. */
export class JobsApi extends Context.Service<
  JobsApi,
  {
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<Job>, ApiError>;
    /** What happened to a job, oldest first. */
    log(id: string): Effect.Effect<ReadonlyArray<JobLogEntry>, ApiError>;
    create(input: NewJob): Effect.Effect<Job, ApiError>;
    /** Looks an address up: a page with what can be taken from it, or a file with its size. */
    resolve(url: string): Effect.Effect<Resolved, ApiError>;
    control(id: string, action: RunAction): Effect.Effect<Job, ApiError>;
    /** Moves a waiting job to just before another one, or to the end for `null`. */
    move(id: string, before: string | null): Effect.Effect<Job, ApiError>;
    /** Puts a job in a category; a finished one's file moves to its folder, while that is on. */
    setCategory(id: string, category: string): Effect.Effect<Job, ApiError>;
    /**
     * Removes a job. An unfinished one is stopped and its partial files are
     * deleted; a finished one keeps its file unless `deleteFile`.
     */
    remove(id: string, deleteFile: boolean): Effect.Effect<RemovedJob, ApiError>;
  }
>()("hoard/web/JobsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    JobsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.jobs.get()),
        log: (id) => request(() => client.api.jobs({ id }).log.get()),
        create: ({ url, fileName, category, engine, media }) => {
          const name = fileName.trim();
          return request(
            () =>
              client.api.jobs.post({
                url: url.trim(),
                cookies: [],
                engine,
                ...(media === null ? {} : { media: wireMedia(media) }),
                ...(category === null ? {} : { category }),
                ...(name === "" ? {} : { fileName: name }),
              }),
            explainCreate,
          );
        },
        resolve: (url) =>
          request(
            () => client.api.jobs.resolve.post({ url: url.trim(), cookies: [] }),
            explainResolve,
          ),
        control: (id, action) =>
          request(() => client.api.jobs({ id })[action].post(), explainControl),
        move: (id, before) =>
          request(() => client.api.jobs({ id }).move.post({ before }), explainControl),
        setCategory: (id, category) =>
          request(() => client.api.jobs({ id }).category.post({ category }), explainCategory),
        remove: (id, deleteFile) =>
          request(
            () =>
              client.api
                .jobs({ id })
                .delete(undefined, { query: { deleteFile: deleteFile ? "true" : "false" } }),
            explainRemove,
          ),
      };
    }),
  );
}
