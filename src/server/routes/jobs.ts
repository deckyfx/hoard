import { Effect, Stream } from "effect";
import { sse, t } from "elysia";

import { TooManyStreams } from "../../domain/ApiKey.ts";
import {
  cookieBytes,
  type CreateJob,
  DASHBOARD,
  type Job,
  type JobCreator,
  type JobNotFound,
  LIMITS,
  UrlRefused,
} from "../../domain/Job.ts";
import { Jobs } from "../ports/Jobs.ts";
import { type Access, callerId, InvalidQuery, type Who } from "./access.ts";

/** What a new job records about who added it: a label, never a reference. */
const creatorOf = (who: Who): JobCreator =>
  who.kind === "key"
    ? { createdBy: who.key.name, createdByKeyId: who.key.id }
    : { createdBy: DASHBOARD, createdByKeyId: null };

/** No control characters, so a value can't add a header or a cookie line. */
const line = t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: 8192 });

const createBody = t.Object({
  url: t.String({ pattern: "^https?://[^\\x00-\\x20]+$", maxLength: 8192 }),
  fileName: t.Optional(
    t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: LIMITS.fileNameLength }),
  ),
  tags: t.Optional(
    t.Array(t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: LIMITS.tagLength }), {
      maxItems: 32,
    }),
  ),
  /** `aria2` when left out; `ytdlp` for a page of a streaming site. */
  engine: t.Optional(t.Union([t.Literal("aria2"), t.Literal("ytdlp")])),
  /** Only with `ytdlp`: what to take. Turned into yt-dlp's options by the server. */
  media: t.Optional(
    t.Object(
      {
        kind: t.Union([t.Literal("video"), t.Literal("audio")]),
        // The heights of MAX_HEIGHTS; the service's type stops them from drifting apart.
        maxHeight: t.Union([t.Null(), t.Literal(1080), t.Literal(720), t.Literal(480)]),
      },
      { additionalProperties: false },
    ),
  ),
  referer: t.Optional(line),
  userAgent: t.Optional(line),
  cookies: t.Optional(
    t.Array(
      t.Object({
        domain: line,
        path: line,
        name: line,
        value: line,
        secure: t.Boolean(),
        httpOnly: t.Boolean(),
        hostOnly: t.Boolean(),
        expirationDate: t.Optional(t.Number()),
      }),
      { maxItems: 500 },
    ),
  ),
});

/**
 * Reads `?deleteFile=`: `true` also deletes a finished job's file; `false` or
 * leaving it out keeps it. In the query, not a body: a DELETE body is dropped by
 * some clients and proxies. Read by hand after the caller is checked, as an
 * Elysia query schema would answer 422 to a request without a caller.
 */
const deleteFileOf = (value: string | undefined): Effect.Effect<boolean, InvalidQuery> => {
  if (value === undefined || value === "false") return Effect.succeed(false);
  if (value === "true") return Effect.succeed(true);
  return Effect.fail(new InvalidQuery({ reason: "deleteFile must be true or false" }));
};

/** Completes when the client goes away. */
const disconnected = (signal: AbortSignal): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) return resume(Effect.void);
    const done = () => resume(Effect.void);
    signal.addEventListener("abort", done, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", done));
  });

/** Sends each job change to the client as a `job` event. */
const jobEvents = (changes: Stream.Stream<Job, JobNotFound>) => {
  const source = Stream.toAsyncIterable(changes)[Symbol.asyncIterator]();
  const events = (async function* () {
    for (let step = await source.next(); !step.done; step = await source.next()) {
      yield sse({ event: "job", data: step.value });
    }
  })();
  // A generator queues `return` behind a pending `next`, so a cancelled response
  // would keep watching until the job changed. Ending the source frees both.
  const close = events.return.bind(events);
  events.return = async (value) => {
    await source.return?.();
    return close(value);
  };
  return events;
};

/**
 * The jobs API under `/api`. Every key and every signed-in admin may use all
 * of it, on every job, whoever added it.
 *
 * `DELETE /api/jobs/:id[?deleteFile=true]` removes a job in any state and answers
 * `{ removed: true, file }`, `file` being what happened to its files (see
 * `RemovedFile`); 404 for no such job, 409 `FileRefused` when the file may not be
 * deleted, in which case nothing changed, 422 `InvalidQuery` for another value.
 */
export const jobRoutes = (access: Access) =>
  access
    .guarded()
    .post(
      "/jobs",
      async ({ request, set, body, status }) => {
        // Both lists may be left out of the request: a job needs only its url.
        const input: CreateJob = { ...body, tags: body.tags ?? [], cookies: body.cookies ?? [] };
        const result = await access.authorize({ request, set }, "caller", (who) =>
          cookieBytes(input.cookies) > LIMITS.cookieBytes
            ? Effect.fail(new UrlRefused({ reason: "The cookies for this URL are too large" }))
            : Jobs.use((jobs) => jobs.create(input, creatorOf(who))),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: createBody },
    )
    .get("/jobs", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.list).pipe(Effect.map((all) => all.slice(0, LIMITS.listedJobs))),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/jobs/:id", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.get(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post("/jobs/:id/pause", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.pause(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post("/jobs/:id/resume", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.resume(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .delete("/jobs/:id", async ({ request, set, params, query, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        deleteFileOf(query["deleteFile"]).pipe(
          Effect.flatMap((deleteFile) =>
            Jobs.use((jobs) => jobs.remove(params.id, { deleteFile })),
          ),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/jobs/:id/events", async ({ request, set, params, status }) => {
      // Fail with a status before the stream starts, not inside it.
      const result = await access.authorize({ request, set }, "caller", (who) =>
        Effect.gen(function* () {
          const jobs = yield* Jobs;
          yield* jobs.get(params.id);
          const release = access.claimStream(callerId(who), LIMITS.streamsPerCaller);
          if (!release) return yield* new TooManyStreams({ limit: LIMITS.streamsPerCaller });
          // Also freed here, in case the response is never read.
          request.signal.addEventListener("abort", release, { once: true });
          // An already aborted signal never fires again.
          if (request.signal.aborted) release();
          // Ends the stream when the client leaves or the caller ends. The job
          // itself goes on: only the watching stops.
          const over = Effect.race(disconnected(request.signal), yield* access.ended(who));
          return jobs
            .watch(params.id)
            .pipe(Stream.interruptWhen(over), Stream.ensuring(Effect.sync(release)));
        }),
      );
      if (!result.ok) return status(result.code, result.body);
      // Elysia adds `Cache-Control: no-cache`; this one tells nginx not to buffer the stream,
      // so a proxy needs no `proxy_buffering off`.
      set.headers["x-accel-buffering"] = "no";
      return jobEvents(result.value);
    });
