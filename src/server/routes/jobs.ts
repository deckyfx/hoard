import { Effect, Exit, type ManagedRuntime, Option, Stream } from "effect";
import { Elysia, sse, t } from "elysia";

import {
  allows,
  type ApiKeyInfo,
  Forbidden,
  type Scope,
  TooManyStreams,
  type Unauthorized,
} from "../../domain/ApiKey.ts";
import {
  cookieBytes,
  type InvalidJobState,
  type Job,
  type JobNotFound,
  LIMITS,
  UrlRefused,
} from "../../domain/Job.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Jobs } from "../ports/Jobs.ts";

/** Runtime the routes run their effects on. */
export type ApiRuntime = ManagedRuntime.ManagedRuntime<Jobs | ApiKeys, never>;

/** Body of every failed API response. */
export interface ErrorBody {
  readonly error: string;
  readonly detail: string;
}

type Failure =
  Unauthorized | Forbidden | JobNotFound | InvalidJobState | UrlRefused | TooManyStreams;

const STATUS = {
  UrlRefused: 400,
  Unauthorized: 401,
  Forbidden: 403,
  JobNotFound: 404,
  InvalidJobState: 409,
  TooManyStreams: 429,
} as const;

const describe = (failure: Failure): string => {
  switch (failure._tag) {
    case "UrlRefused":
      return failure.reason;
    case "Unauthorized":
      return "Missing, unknown or revoked API key";
    case "Forbidden":
      return `This key lacks the ${failure.scope} scope`;
    case "JobNotFound":
      return "No such job";
    case "TooManyStreams":
      return `This key already has ${failure.limit} progress streams open`;
    case "InvalidJobState":
      return `Not possible while the job is ${failure.state}`;
  }
};

/** No control characters, so a value can't add a header or a cookie line. */
const line = t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: 8192 });

const createBody = t.Object({
  url: t.String({ pattern: "^https?://[^\\x00-\\x20]+$", maxLength: 8192 }),
  fileName: t.Optional(
    t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: LIMITS.fileNameLength }),
  ),
  tags: t.Array(t.String({ pattern: "^[^\\x00-\\x1f]*$", maxLength: LIMITS.tagLength }), {
    maxItems: 32,
  }),
  referer: t.Optional(line),
  userAgent: t.Optional(line),
  cookies: t.Array(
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
});

/** Thrown while parsing to answer without reading the body. */
class Refused extends Error {
  constructor(
    readonly code: (typeof STATUS)[keyof typeof STATUS] | 500,
    readonly body: ErrorBody,
  ) {
    super(body.error);
    this.name = "Refused";
  }
}

/** The key in `Authorization: Bearer …`, or an empty string. */
const bearer = (request: Request): string =>
  request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";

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

/** Settings of the routes. */
export interface RouteOptions {
  /** How often an open event stream checks that its key still works. */
  readonly keyRecheckMillis?: number;
}

/** Routes under `/api`. All of them need a key: `Authorization: Bearer hk_…`. */
export const jobRoutes = (runtime: ApiRuntime, { keyRecheckMillis = 5000 }: RouteOptions = {}) => {
  /** Completes once the key is revoked. */
  const revoked = (keys: ApiKeys["Service"], secret: string) =>
    Effect.sleep(keyRecheckMillis).pipe(
      // Suspended, so each round asks the key store again.
      Effect.andThen(Effect.suspend(() => keys.authenticate(secret))),
      Effect.forever,
      Effect.ignore,
    );

  /** Open progress streams, by key secret: a replacement key starts with none. */
  const streams = new Map<string, number>();
  /** Takes one of the key's stream slots. The release it returns acts once. */
  const claimStream = (secret: string): (() => void) | null => {
    const open = streams.get(secret) ?? 0;
    if (open >= LIMITS.streamsPerKey) return null;
    streams.set(secret, open + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (streams.get(secret) ?? 1) - 1;
      if (left > 0) streams.set(secret, left);
      else streams.delete(secret);
    };
  };

  /** Checks the key and its scope, then runs `use`. */
  const authorized = async <A, E extends Failure>(
    request: Request,
    scope: Scope | null,
    use: (jobs: Jobs["Service"], key: ApiKeyInfo, keys: ApiKeys["Service"]) => Effect.Effect<A, E>,
  ) => {
    const program = Effect.gen(function* () {
      const keys = yield* ApiKeys;
      const key = yield* keys.authenticate(bearer(request));
      if (scope !== null && !allows(key, scope)) {
        return yield* new Forbidden({ scope });
      }
      return yield* use(yield* Jobs, key, keys);
    });
    const exit = await runtime.runPromiseExit(program);
    if (Exit.isSuccess(exit)) return { ok: true as const, value: exit.value };

    const failure = Exit.findErrorOption(exit);
    if (Option.isSome(failure)) {
      const error: Failure = failure.value;
      return {
        ok: false as const,
        code: STATUS[error._tag],
        body: { error: error._tag, detail: describe(error) },
      };
    }
    // Defects may hold internals; the client only learns that it failed.
    console.error(`Request failed: ${new URL(request.url).pathname}`, exit.cause);
    return {
      ok: false as const,
      code: 500 as const,
      body: { error: "InternalError", detail: "Unexpected error" },
    };
  };

  return (
    new Elysia({ prefix: "/api" })
      // Without a key, a body is neither parsed nor validated. This is a parse
      // hook, not `onRequest`: that one is global, and stops Bun serving the page.
      .onParse(async ({ request }) => {
        const result = await authorized(request, null, () => Effect.void);
        if (!result.ok) throw new Refused(result.code, result.body);
      })
      .onError(({ error, status }) =>
        error instanceof Error && error.cause instanceof Refused
          ? status(error.cause.code, error.cause.body)
          : undefined,
      )
      .get("/me", async ({ request, status }) => {
        const result = await authorized(request, null, (_, { name, scopes }) =>
          Effect.succeed({ name, scopes }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      })
      .post(
        "/jobs",
        async ({ request, body, status }) => {
          const result = await authorized(request, "jobs:add", (jobs) =>
            cookieBytes(body.cookies) > LIMITS.cookieBytes
              ? Effect.fail(new UrlRefused({ reason: "The cookies for this URL are too large" }))
              : jobs.create(body),
          );
          return result.ok ? result.value : status(result.code, result.body);
        },
        { body: createBody },
      )
      .get("/jobs", async ({ request, status }) => {
        const result = await authorized(request, "jobs:read", (jobs) =>
          jobs.list.pipe(Effect.map((all) => all.slice(0, LIMITS.listedJobs))),
        );
        return result.ok ? result.value : status(result.code, result.body);
      })
      .get("/jobs/:id", async ({ request, params, status }) => {
        const result = await authorized(request, "jobs:read", (jobs) => jobs.get(params.id));
        return result.ok ? result.value : status(result.code, result.body);
      })
      .post("/jobs/:id/pause", async ({ request, params, status }) => {
        const result = await authorized(request, "jobs:add", (jobs) => jobs.pause(params.id));
        return result.ok ? result.value : status(result.code, result.body);
      })
      .post("/jobs/:id/resume", async ({ request, params, status }) => {
        const result = await authorized(request, "jobs:add", (jobs) => jobs.resume(params.id));
        return result.ok ? result.value : status(result.code, result.body);
      })
      .post("/jobs/:id/cancel", async ({ request, params, status }) => {
        const result = await authorized(request, "jobs:add", (jobs) => jobs.cancel(params.id));
        return result.ok ? result.value : status(result.code, result.body);
      })
      .get("/jobs/:id/events", async ({ request, params, status }) => {
        // Fail with a status before the stream starts, not inside it.
        const result = await authorized(request, "jobs:read", (jobs, _, keys) =>
          Effect.gen(function* () {
            yield* jobs.get(params.id);
            const release = claimStream(bearer(request));
            if (!release) return yield* new TooManyStreams({ limit: LIMITS.streamsPerKey });
            // Also freed here, in case the response is never read.
            request.signal.addEventListener("abort", release, { once: true });
            // An already aborted signal never fires again.
            if (request.signal.aborted) release();
            // Ends the stream when the client leaves or the key is revoked.
            const over = Effect.race(disconnected(request.signal), revoked(keys, bearer(request)));
            return jobs
              .watch(params.id)
              .pipe(Stream.interruptWhen(over), Stream.ensuring(Effect.sync(release)));
          }),
        );
        return result.ok ? jobEvents(result.value) : status(result.code, result.body);
      })
  );
};
