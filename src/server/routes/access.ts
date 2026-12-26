import { Cause, Effect, Exit, type ManagedRuntime, Option, Schema } from "effect";
import { Elysia } from "elysia";

import {
  type ApiKeyExists,
  type ApiKeyInfo,
  type ApiKeyNotFound,
  type TooManyStreams,
  Unauthorized,
} from "../../domain/ApiKey.ts";
import {
  CrossOrigin,
  type InvalidPassword,
  type InvalidUsername,
  type LoginBusy,
  type LoginFailed,
  type LoginThrottled,
  SESSION_LIFETIME_MS,
  type SetupDone,
  type SetupKeyWrong,
} from "../../domain/Auth.ts";
import type { CaptureRulesRefused } from "../../domain/Capture.ts";
import type { CategoryNotFound, CategoryRefused } from "../../domain/Category.ts";
import type { FileRefused, InvalidJobState, JobNotFound, UrlRefused } from "../../domain/Job.ts";
import type {
  PluginBusy,
  PluginNotFound,
  PluginRefused,
  PluginUnavailable,
} from "../../domain/Plugin.ts";
import type { LookupBusy, LookupFailed } from "../../domain/Resolve.ts";
import type {
  EjsEngineUnavailable,
  ToolBusy,
  ToolNotFound,
  ToolNotUpdatable,
  ToolUpdateFailed,
  ToolVersionChanged,
} from "../../domain/Tools.ts";
import { Admins, type AdminSession } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import type { Categories } from "../ports/Categories.ts";
import type { Jobs } from "../ports/Jobs.ts";
import type { PageLookup } from "../ports/PageLookup.ts";
import type { Plugins } from "../ports/Plugins.ts";
import type { Settings } from "../ports/Settings.ts";
import type { Tools } from "../ports/Tools.ts";

/** A query parameter has a value the route does not take. `reason` is safe to show. */
export class InvalidQuery extends Schema.TaggedError<InvalidQuery>()("InvalidQuery", {
  reason: Schema.String,
}) {}

/** Services a route's effect may use. */
type Services = Jobs | PageLookup | ApiKeys | Admins | Settings | Tools | Categories | Plugins;

/** Runtime the routes run their effects on. */
export type ApiRuntime = ManagedRuntime.ManagedRuntime<Services, never>;

/** Body of every failed API response. */
export interface ErrorBody {
  readonly error: string;
  readonly detail: string;
}

/** Every failure a route answers with a status. */
export type Failure =
  | Unauthorized
  | CrossOrigin
  | ApiKeyExists
  | ApiKeyNotFound
  | JobNotFound
  | InvalidJobState
  | FileRefused
  | CategoryNotFound
  | CategoryRefused
  | CaptureRulesRefused
  | InvalidQuery
  | UrlRefused
  | LookupFailed
  | LookupBusy
  | TooManyStreams
  | LoginFailed
  | LoginThrottled
  | LoginBusy
  | SetupDone
  | SetupKeyWrong
  | InvalidUsername
  | InvalidPassword
  | ToolNotFound
  | ToolNotUpdatable
  | ToolBusy
  | ToolVersionChanged
  | ToolUpdateFailed
  | EjsEngineUnavailable
  | PluginNotFound
  | PluginBusy
  | PluginRefused
  | PluginUnavailable;

const STATUS = {
  UrlRefused: 400,
  Unauthorized: 401,
  LoginFailed: 401,
  CrossOrigin: 403,
  SetupKeyWrong: 403,
  JobNotFound: 404,
  ApiKeyNotFound: 404,
  ToolNotFound: 404,
  PluginNotFound: 404,
  CategoryNotFound: 404,
  InvalidJobState: 409,
  FileRefused: 409,
  CategoryRefused: 409,
  ApiKeyExists: 409,
  SetupDone: 409,
  ToolBusy: 409,
  PluginBusy: 409,
  ToolVersionChanged: 409,
  EjsEngineUnavailable: 409,
  CaptureRulesRefused: 422,
  InvalidUsername: 422,
  InvalidPassword: 422,
  InvalidQuery: 422,
  LookupFailed: 422,
  ToolNotUpdatable: 422,
  PluginRefused: 422,
  TooManyStreams: 429,
  // Busy, as for sign-ins: the caller may try again shortly.
  LookupBusy: 429,
  LoginThrottled: 429,
  LoginBusy: 429,
  ToolUpdateFailed: 502,
  PluginUnavailable: 502,
} as const;

/** A status a failed request can get. */
export type FailureStatus = (typeof STATUS)[keyof typeof STATUS] | 500;

const UNAUTHORIZED: Readonly<Record<Unauthorized["reason"], string>> = {
  missing: "Sign in, or send an API key",
  key: "Missing, unknown or revoked API key",
  session: "Not signed in, or the sign-in has expired",
  "admin-only": "This needs the admin sign-in; an API key cannot do it",
};

/** What the client is told about a failure. */
const describe = (failure: Failure): string => {
  switch (failure._tag) {
    case "UrlRefused":
    case "LookupFailed":
      return failure.reason;
    case "LookupBusy":
      return `${failure.limit} pages are being looked up already; try again shortly`;
    case "Unauthorized":
      return UNAUTHORIZED[failure.reason];
    case "LoginFailed":
      return "Wrong username or password";
    case "CrossOrigin":
      return "Refused a signed-in request from another site";
    case "SetupDone":
      return "This server already has an admin";
    case "SetupKeyWrong":
      return "That is not the setup key this server issued when it started";
    case "InvalidUsername":
    case "InvalidPassword":
    case "InvalidQuery":
      return failure.reason;
    case "JobNotFound":
      return "No such job";
    case "ApiKeyNotFound":
      return `No key is named "${failure.keyName}"`;
    case "ApiKeyExists":
      return `A key named "${failure.keyName}" already exists`;
    case "TooManyStreams":
      return `This caller already has ${failure.limit} progress streams open`;
    case "LoginThrottled":
      return `Too many failed sign-ins; try again in ${failure.retryAfterSeconds} seconds`;
    case "LoginBusy":
      return "Too many sign-ins at once; try again shortly";
    case "InvalidJobState":
      return `Not possible while the job is ${failure.state}`;
    case "FileRefused":
    case "CategoryRefused":
    case "CaptureRulesRefused":
      return failure.reason;
    case "CategoryNotFound":
      return "No such category";
    case "ToolNotFound":
      return "No such tool";
    case "PluginNotFound":
      return "No such plugin";
    case "PluginBusy":
      return "Another plugin is being installed, changed or removed";
    case "PluginRefused":
    case "PluginUnavailable":
    case "ToolNotUpdatable":
    case "ToolUpdateFailed":
      return failure.reason;
    case "ToolBusy":
      return "Another check, update or removal of this tool is running";
    case "ToolVersionChanged":
      return `The newest release is now ${failure.latest}; check again`;
    case "EjsEngineUnavailable":
      return "Deno is not installed, or does not run";
  }
};

/** The session cookie's name. */
export const SESSION_COOKIE = "hoard_session";

/** The first value of a header that proxies may have appended to. */
const firstValue = (header: string | null): string | null => header?.split(",")[0]?.trim() || null;

/**
 * Whether the client reached Hoard over HTTPS: the request's own scheme, or
 * `X-Forwarded-Proto` from a proxy. Only decides the cookie's `Secure` flag; a
 * client that lies gets a cookie its own browser will not send back.
 */
export const overHttps = (request: Request): boolean =>
  new URL(request.url).protocol === "https:" ||
  firstValue(request.headers.get("x-forwarded-proto"))?.toLowerCase() === "https";

/**
 * Whether `Origin` names this server: its host must equal `X-Forwarded-Host`
 * behind a proxy, else `Host`. A missing or `null` origin does not.
 */
export const fromSameOrigin = (request: Request): boolean => {
  const origin = URL.parse(request.headers.get("origin") ?? "");
  if (!origin || (origin.protocol !== "http:" && origin.protocol !== "https:")) return false;
  const host =
    firstValue(request.headers.get("x-forwarded-host")) ??
    firstValue(request.headers.get("host")) ??
    new URL(request.url).host;
  // Parsed with the origin's scheme, so a default port compares equal.
  return URL.parse(`${origin.protocol}//${host}`)?.host === origin.host;
};

/** The class and code of a defect, such as `Error SQLITE_BUSY`: enough to act on, nothing it quotes. */
const defectKind = (cause: Cause.Cause<unknown>): string => {
  const defect = Cause.squash(cause);
  if (!(defect instanceof Error)) return "not an Error";
  return "code" in defect && typeof defect.code === "string"
    ? `${defect.name} ${defect.code}`
    : defect.name;
};

/** Methods that change nothing, and so need no `Origin`. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** `Bearer`, case-insensitive, then at most a token: the only scheme that names a key. */
const BEARER = /^Bearer(?:[ \t]+(.*))?$/i;

/**
 * The secret in `Authorization: Bearer …`, or `null` when the request names
 * no key.
 *
 * Only the `Bearer` scheme names a key. Any other scheme (`Basic` from a
 * proxy's own basic auth, say) is not Hoard's and is ignored, so the caller is
 * judged by the cookie, with its Origin check. An empty header, and `Bearer`
 * with an empty token, do name a key, a failed one: they never fall back to
 * the cookie.
 */
export const bearer = (request: Request): string | null => {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  if (header === "") return "";
  const match = BEARER.exec(header);
  return match === null ? null : (match[1] ?? "");
};

/** The session token in the cookie, or `null`. */
export const sessionToken = (request: Request): string | null =>
  new Bun.CookieMap(request.headers.get("cookie") ?? "").get(SESSION_COOKIE) || null;

/** `Set-Cookie` for a session; an empty token clears the cookie. */
export const sessionCookie = (request: Request, token: string): string =>
  new Bun.Cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    path: "/api",
    maxAge: token === "" ? 0 : SESSION_LIFETIME_MS / 1000,
    secure: overHttps(request),
  }).serialize();

/** Who made a request. */
export type Who =
  | { readonly kind: "key"; readonly key: ApiKeyInfo; readonly secret: string }
  | {
      readonly kind: "admin";
      readonly session: AdminSession;
      readonly token: string;
      readonly renewed: boolean;
    };

/** Names a key's streams: a replacement key starts with none. */
export const keyCaller = (keyId: number): string => `key:${keyId}`;

/** Names a session's streams. */
export const sessionCaller = (sessionId: number): string => `session:${sessionId}`;

/** Names the streams of a request's caller. */
export const callerId = (who: Who): string =>
  who.kind === "key" ? keyCaller(who.key.id) : sessionCaller(who.session.sessionId);

/**
 * Finds the caller. A request with a `Bearer` (or empty) `Authorization`
 * header is judged by the key alone, cookie or not; any other request is
 * judged by the cookie, and when it changes something it must come from this
 * server's origin. A header that is no key cannot dodge that check: it is
 * ignored, not trusted.
 */
const identify = (request: Request): Effect.Effect<Who, Unauthorized | CrossOrigin, Services> =>
  Effect.gen(function* () {
    const secret = bearer(request);
    if (secret !== null) {
      const key = yield* (yield* ApiKeys).authenticate(secret);
      return { kind: "key", key, secret } as const;
    }
    const token = sessionToken(request);
    if (token === null) return yield* new Unauthorized({ reason: "missing" });
    // Before the lookup, so another site's request cannot even renew a session.
    if (!SAFE_METHODS.has(request.method) && !fromSameOrigin(request)) {
      return yield* new CrossOrigin();
    }
    const { renewed, ...session } = yield* (yield* Admins).authenticate(token);
    return { kind: "admin", session, token, renewed } as const;
  });

/** What a route asked of the caller. */
export type Need = "caller" | "admin";

/** The part of Elysia's `set` the routes write to. */
export interface ResponseHeaders {
  headers: Record<string, string | number>;
}

/** The outcome of a route's effect. */
export type Result<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly code: FailureStatus; readonly body: ErrorBody };

/** Thrown while parsing to answer without reading the body. */
class Refused extends Error {
  constructor(
    readonly code: FailureStatus,
    readonly body: ErrorBody,
  ) {
    super(body.error);
    this.name = "Refused";
  }
}

/** Settings of the routes. */
export interface RouteOptions {
  /** How often an open event stream checks that its key or session still works. */
  readonly recheckMillis?: number;
  /**
   * How many rechecks of a stream in a row may fail to check at all (a storage
   * defect) before the stream is closed. Defaults to {@link MAX_FAILED_RECHECKS}.
   */
  readonly maxFailedRechecks?: number;
}

/** Failed rechecks in a row that close a stream: about a minute at the default 5 s interval. */
export const MAX_FAILED_RECHECKS = 12;

/** Caller checks, progress-stream slots and the signals that end a caller's streams. */
export type Access = ReturnType<typeof makeAccess>;

/**
 * Builds the access rules for one app.
 *
 * @param runtime - Runs every route's effect.
 */
export const makeAccess = (
  runtime: ApiRuntime,
  { recheckMillis = 5000, maxFailedRechecks = MAX_FAILED_RECHECKS }: RouteOptions = {},
) => {
  /** Runs `program` and turns its exit into a status and a body. */
  const run = async <A>(
    request: Request,
    set: ResponseHeaders | null,
    program: Effect.Effect<A, Failure, Services>,
  ): Promise<Result<A>> => {
    const exit = await runtime.runPromiseExit(program);
    if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };

    const failure = Exit.findErrorOption(exit);
    if (Option.isSome(failure)) {
      const error: Failure = failure.value;
      if (error._tag === "LoginThrottled" && set) {
        set.headers["retry-after"] = String(error.retryAfterSeconds);
      }
      return {
        ok: false,
        code: STATUS[error._tag],
        body: { error: error._tag, detail: describe(error) },
      };
    }
    // Defects may hold internals; the client only learns that it failed.
    // Class and code only: a storage error can quote what it was asked, and a request holds a key or a session.
    console.error(`Request failed: ${new URL(request.url).pathname} ${defectKind(exit.cause)}`);
    return { ok: false, code: 500, body: { error: "InternalError", detail: "Unexpected error" } };
  };

  /**
   * Checks the caller, then runs `use`. A session that was renewed gets its
   * cookie again, with the new lifetime.
   */
  const authorize = <A, E extends Failure>(
    context: { readonly request: Request; readonly set: ResponseHeaders | null },
    need: Need,
    use: (who: Who) => Effect.Effect<A, E, Services>,
  ): Promise<Result<A>> =>
    run(
      context.request,
      context.set,
      Effect.gen(function* () {
        const who = yield* identify(context.request);
        if (need === "admin" && who.kind !== "admin") {
          return yield* new Unauthorized({ reason: "admin-only" });
        }
        if (who.kind === "admin" && who.renewed && context.set) {
          context.set.headers["set-cookie"] = sessionCookie(context.request, who.token);
        }
        return yield* use(who);
      }),
    );

  /** Open progress streams, by caller. */
  const streams = new Map<string, number>();
  /** What ends each caller's open streams at once. */
  const enders = new Map<string, Set<() => void>>();

  /** Takes one of the caller's stream slots. The release it returns acts once. */
  const claimStream = (id: string, limit: number): (() => void) | null => {
    const open = streams.get(id) ?? 0;
    if (open >= limit) return null;
    streams.set(id, open + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (streams.get(id) ?? 1) - 1;
      if (left > 0) streams.set(id, left);
      else streams.delete(id);
    };
  };

  /** Completes when this process revokes the key or ends the session. */
  const signalled = (id: string): Effect.Effect<void> =>
    Effect.callback<void>((resume) => {
      const done = () => resume(Effect.void);
      const set = enders.get(id) ?? new Set();
      set.add(done);
      enders.set(id, set);
      return Effect.sync(() => {
        set.delete(done);
        if (set.size === 0 && enders.get(id) === set) enders.delete(id);
      });
    });

  /**
   * An effect that completes once the caller no longer works: at once when
   * this process ended it, and within `recheckMillis` when another process
   * did (the command line) or the session expired.
   *
   * An answer of "no" ends a stream: a key or session the store says is
   * unknown, revoked or expired. Each round's cause is caught, so a thrown or
   * defect storage error (`SQLITE_BUSY`, an I/O error) does not stop the loop.
   * "Could not check" counts as still valid and is tried again next round: a
   * busy database must not cut every viewer off, and a revoke is only delayed
   * by a round. But storage that stays broken cannot vouch for the caller, so
   * after `maxFailedRechecks` such rounds in a row the stream ends (fail
   * closed); a round that checks resets the count. The first failure of a run
   * and the end are logged, by the error's kind only: a driver's message may
   * quote the query's values, and those hold the secret.
   *
   * A session is checked with `check`, which never renews it: a renewal made
   * here would reach no cookie, and the stored expiry and the browser's would
   * drift apart.
   */
  const ended = (who: Who): Effect.Effect<Effect.Effect<void>, never, Services> =>
    Effect.map(Effect.all([Effect.service(ApiKeys), Effect.service(Admins)]), ([keys, admins]) => {
      // Suspended, so each round asks the store again.
      const check = Effect.suspend(() =>
        who.kind === "key"
          ? Effect.asVoid(keys.authenticate(who.secret))
          : Effect.asVoid(admins.check(who.token)),
      );
      /** Failed rounds in a row, of this stream. */
      let failed = 0;
      /** Completes when a round was answered "no", or storage failed too often in a row. */
      const round = Effect.exit(check).pipe(
        Effect.flatMap((exit): Effect.Effect<boolean> => {
          if (Exit.isSuccess(exit)) {
            failed = 0;
            return Effect.succeed(false);
          }
          if (Option.isSome(Exit.findErrorOption(exit))) return Effect.succeed(true);
          failed += 1;
          return Effect.sync(() => {
            const kind = defectKind(exit.cause);
            if (failed >= maxFailedRechecks) {
              console.error(
                `Stream recheck failed ${failed} times in a row, closing the stream: ${kind}`,
              );
              return true;
            }
            if (failed === 1) console.error(`Stream recheck failed, retrying: ${kind}`);
            return false;
          });
        }),
      );
      const failing = Effect.sleep(recheckMillis).pipe(
        Effect.andThen(round),
        Effect.repeat({ until: (stop) => stop }),
        Effect.asVoid,
      );
      return Effect.race(signalled(callerId(who)), failing);
    });

  /** Ends the open streams of a revoked key or an ended session, named by {@link callerId}. */
  const end = (id: string): void => {
    for (const done of [...(enders.get(id) ?? [])]) done();
  };

  /**
   * `/api` routes that need a caller (or, with `need` of `"admin"`, the admin
   * session). Without one, a body is neither parsed nor validated, so a key
   * that may not use an admin-only route gets 401 whatever its body, never
   * 422. This is a parse hook, not `onRequest`: that one is global, and stops
   * Bun serving the page.
   *
   * @param need - What every route of this instance asks of the caller.
   */
  const guarded = (need: Need = "caller") =>
    new Elysia({ prefix: "/api" })
      .onParse(async ({ request, set }) => {
        // With `set`, so a session renewed here gets its cookie again.
        const result = await authorize({ request, set }, need, () => Effect.void);
        if (!result.ok) throw new Refused(result.code, result.body);
      })
      .onError(({ error, status }) =>
        error instanceof Error && error.cause instanceof Refused
          ? status(error.cause.code, error.cause.body)
          : undefined,
      );

  return { run, authorize, claimStream, ended, end, guarded };
};
