import { Effect, Stream } from "effect";
import { sse, t } from "elysia";

import { TooManyStreams } from "../../domain/ApiKey.ts";
import {
  cookieBytes,
  type CreateJob,
  DASHBOARD,
  isFinished,
  type Job,
  type JobCreator,
  type JobNotFound,
  LIMITS,
  MEDIA_LIMITS,
  SUBTITLE_LANG,
  UrlRefused,
} from "../../domain/Job.ts";
import type { ResolveRequest } from "../../domain/Resolve.ts";
import { suggestTags } from "../jobs/suggestTags.ts";
import { Jobs } from "../ports/Jobs.ts";
import { PageLookup } from "../ports/PageLookup.ts";
import { type Access, callerId, InvalidQuery, type Who } from "./access.ts";

/** What a new job records about who added it: a label, never a reference. */
const creatorOf = (who: Who): JobCreator =>
  who.kind === "key"
    ? { createdBy: who.key.name, createdByKeyId: who.key.id }
    : { createdBy: DASHBOARD, createdByKeyId: null };

/** No control characters, so a value can't add a header or a cookie line. */
const line = t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: 8192 });

/** What a client sends about the address, for a job and for a lookup alike. */
const address = {
  url: t.String({ pattern: "^https?://[^\\x00-\\x20]+$", maxLength: 8192 }),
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
};

const createBody = t.Object({
  ...address,
  fileName: t.Optional(
    t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: LIMITS.fileNameLength }),
  ),
  tags: t.Optional(
    t.Array(t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: LIMITS.tagLength }), {
      maxItems: 32,
    }),
  ),
  /** A category's id, from `GET /api/categories`; left out, the file's name says. */
  category: t.Optional(t.String({ maxLength: 64 })),
  /**
   * `aria2` when left out; `ytdlp` for a page of a streaming site; `auto` to
   * have the address looked up when the job starts, which picks one of them.
   */
  engine: t.Optional(t.Union([t.Literal("aria2"), t.Literal("ytdlp"), t.Literal("auto")])),
  /** Only with `ytdlp`: what to take. Turned into yt-dlp's options by the server. */
  media: t.Optional(
    t.Object(
      {
        kind: t.Union([t.Literal("video"), t.Literal("audio")]),
        maxHeight: t.Union([t.Null(), t.Integer({ minimum: 1, maximum: MEDIA_LIMITS.height })]),
        subtitles: t.Optional(
          t.Array(
            t.Object(
              { lang: t.String({ pattern: SUBTITLE_LANG.source }), auto: t.Boolean() },
              { additionalProperties: false },
            ),
            { maxItems: MEDIA_LIMITS.subtitles },
          ),
        ),
      },
      { additionalProperties: false },
    ),
  ),
});

/** The waiting job to go before, or `null` for the end of the queue. */
const moveBody = t.Object({ before: t.Union([t.Null(), t.String({ maxLength: 64 })]) });

/** The category the job goes to, by its id. */
const categoryBody = t.Object({ category: t.String({ maxLength: 64 }) });

/** What a lookup takes: the address and what reaches its site, as for a job. */
const resolveBody = t.Object(address);

/** The cookies' size, checked before the job or lookup is touched. */
const cookiesFit = (cookies: CreateJob["cookies"]) =>
  cookieBytes(cookies) > LIMITS.cookieBytes
    ? Effect.fail(new UrlRefused({ reason: "The cookies for this URL are too large" }))
    : Effect.void;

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
 * `POST /api/jobs/resolve` looks an address up without adding a job and
 * answers `Resolved` (a file probed for its size and type; an address yt-dlp
 * does not know is answered as a file), with tags to offer: 400 `UrlRefused` for an address Hoard
 * will not fetch, 422 `LookupFailed` when the lookup fails (a playlist among them), 429
 * `LookupBusy` when as many lookups as allowed (`LOOKUP_LIMITS`) are running already.
 *
 * `POST /api/jobs/:id/move` `{before}` moves a waiting job in the queue, to just
 * before the job `before` names or to the end for `null`: 404 when either is
 * gone, 409 `InvalidJobState` when the job is no longer waiting.
 *
 * `POST /api/jobs/:id/category` `{category}` puts a job in a category, and moves
 * a finished one's file to its folder: 404 when either is gone, 409
 * `FileRefused` when the file may not be moved, in which case nothing changed.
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
          cookiesFit(input.cookies).pipe(
            Effect.andThen(Jobs.use((jobs) => jobs.create(input, creatorOf(who)))),
          ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: createBody },
    )
    .post(
      "/jobs/resolve",
      async ({ request, set, body, status }) => {
        const input: ResolveRequest = { ...body, cookies: body.cookies ?? [] };
        const result = await access.authorize({ request, set }, "caller", () =>
          cookiesFit(input.cookies).pipe(
            Effect.andThen(PageLookup.use((lookup) => lookup.inspect(input))),
            Effect.flatMap((found) =>
              Jobs.use((jobs) => jobs.list).pipe(
                Effect.map((all) => ({
                  ...found,
                  suggestedTags: suggestTags(input.url, found.suggestedTags, all),
                })),
              ),
            ),
          ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: resolveBody },
    )
    .get("/jobs", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        // An unfinished job is always listed: the ones added first are the next to start.
        Jobs.use((jobs) => jobs.list).pipe(
          Effect.map((all) =>
            all.filter((job, index) => index < LIMITS.listedJobs || !isFinished(job.state)),
          ),
        ),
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
    .post(
      "/jobs/:id/move",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "caller", () =>
          Jobs.use((jobs) => jobs.move(params.id, body.before)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: moveBody },
    )
    .post(
      "/jobs/:id/category",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "caller", () =>
          Jobs.use((jobs) => jobs.setCategory(params.id, body.category)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: categoryBody },
    )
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
