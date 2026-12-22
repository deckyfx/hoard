import { Effect, Option } from "effect";
import { Elysia, t } from "elysia";

import { ApiKeyNotFound, NAME_PATTERN, Unauthorized } from "../../domain/ApiKey.ts";
import {
  type AuthStatus,
  type Caller,
  CrossOrigin,
  InvalidUsername,
  LoginBusy,
  LoginFailed,
  LoginThrottled,
  PASSWORD,
  SetupDone,
  SetupKeyWrong,
  usernameProblem,
} from "../../domain/Auth.ts";
import { LoginLimiter } from "../auth/limits.ts";
import { preparePasswordCheck } from "../auth/secret.ts";
import { SetupKey } from "../auth/setup-key.ts";
import { Admins } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import {
  type Access,
  bearer,
  fromSameOrigin,
  keyCaller,
  sessionCaller,
  sessionCookie,
  sessionToken,
} from "./access.ts";

const loginBody = t.Object({
  username: t.String({ minLength: 1, maxLength: 64 }),
  // Characters here; the login route refuses more than the byte limit before it hashes.
  password: t.String({ minLength: 1, maxLength: PASSWORD.maxBytes }),
});

/**
 * Every field is optional, and so is the body: a caller without the setup key must
 * meet its 403, whatever else is missing, and Elysia's schema check runs before the
 * handler. The route asks for the username and password only once the key has matched.
 */
const setupBody = t.Optional(
  t.Object({
    setupKey: t.Optional(t.String({ maxLength: 200 })),
    username: t.Optional(t.String({ maxLength: 64 })),
    // Characters here; the store refuses more than the byte limit before it hashes.
    password: t.Optional(t.String({ maxLength: PASSWORD.maxBytes })),
  }),
);

const keyBody = t.Object({ name: t.String({ pattern: NAME_PATTERN }) });

/**
 * Sign-in routes under `/api`. They sit outside the guarded routes, whose
 * parse hook refuses a body from a request without a caller.
 *
 * - `GET /api/auth`: whether an admin exists, for the first screen
 * - `POST /api/login`: sets the session cookie
 * - `POST /api/setup`: makes the first admin, given the setup key; sets the session cookie
 * - `POST /api/logout`: ends the session and clears the cookie
 *
 * @param limiter - Login backoff and concurrency; in memory, per app. Setup never
 * touches it, so nothing sent to `/api/login` can change what `/api/setup` answers.
 * @param setup - The key that guards `POST /api/setup`.
 * @param setupChecks - The cap on password hashes running for setups that
 * presented the right key. Apart from the login cap, so a flood of logins
 * cannot turn the key holder away.
 */
export const sessionRoutes = (
  access: Access,
  limiter = new LoginLimiter(),
  setup = new SetupKey(null),
  setupChecks = new LoginLimiter(),
) => {
  // So the first login with an unknown username takes no longer than others.
  void preparePasswordCheck();
  return new Elysia({ prefix: "/api" })
    .get("/auth", async ({ request, status }) => {
      const result = await access.run(
        request,
        null,
        Admins.use((admins) => admins.configured).pipe(
          Effect.map((adminConfigured): AuthStatus => ({ adminConfigured })),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post(
      "/login",
      async ({ request, set, body, status }) => {
        const result = await access.run(
          request,
          set,
          Effect.gen(function* () {
            // It sets the cookie, so it obeys the cookie's rule.
            if (!fromSameOrigin(request)) return yield* new CrossOrigin();
            // No password this long can exist (`admin set` refuses it), so it is a wrong
            // password: the same answer, before any hashing, and not counted against the
            // username, since it tells nothing about it.
            if (Buffer.byteLength(body.password) > PASSWORD.maxBytes) {
              console.warn("Login failed");
              return yield* new LoginFailed();
            }
            const wait = limiter.waitSeconds(body.username);
            if (wait > 0) return yield* new LoginThrottled({ retryAfterSeconds: wait });
            if (!limiter.begin()) return yield* new LoginBusy();
            const admins = yield* Admins;
            const session = yield* admins.login(body.username, body.password).pipe(
              Effect.tapError(() =>
                Effect.sync(() => {
                  limiter.failed(body.username);
                  // Never the username: people type passwords into it.
                  console.warn("Login failed");
                }),
              ),
              Effect.ensuring(Effect.sync(() => limiter.end())),
            );
            limiter.succeeded(body.username);
            set.headers["set-cookie"] = sessionCookie(request, session.token);
            return { username: session.username };
          }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: loginBody },
    )
    .post(
      "/setup",
      async ({ request, set, body, status }) => {
        const result = await access.run(
          request,
          set,
          Effect.gen(function* () {
            const admins = yield* Admins;
            // First, so a finished setup is no free way to spend argon2 time.
            if (yield* admins.configured) return yield* new SetupDone();
            // It sets the cookie, so it obeys the cookie's rule.
            if (!fromSameOrigin(request)) return yield* new CrossOrigin();
            // No back-off and no counter on a wrong key: it has 192 random bits, so
            // guessing is hopeless, and a counter would let anyone lock the owner out.
            if (!setup.matches(body?.setupKey ?? "")) {
              // Never the key sent: people paste passwords into the wrong box.
              console.warn("Setup failed: wrong setup key");
              return yield* new SetupKeyWrong();
            }
            // The caller holds the key, so a missing or empty field is theirs to hear about.
            const { username, password } = body ?? {};
            if (
              username === undefined ||
              username === "" ||
              password === undefined ||
              password === ""
            ) {
              return yield* new InvalidUsername({ reason: "Enter a username and a password" });
            }
            const problem = usernameProblem(username);
            if (problem !== null) return yield* new InvalidUsername({ reason: problem });
            if (!setupChecks.begin()) return yield* new LoginBusy();
            const session = yield* admins
              .insertFirstAdmin(username, password)
              .pipe(Effect.ensuring(Effect.sync(() => setupChecks.end())));
            if (!setup.retire()) {
              console.warn(
                `Could not remove ${setup.path ?? "the setup key file"}; delete it yourself.`,
              );
            }
            console.log("First admin created");
            set.headers["set-cookie"] = sessionCookie(request, session.token);
            return { username: session.username };
          }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: setupBody },
    )
    .post("/logout", async ({ request, set, status }) => {
      const result = await access.run(
        request,
        set,
        Effect.gen(function* () {
          // A key is judged alone, and a key has no session.
          if (bearer(request) !== null) {
            return yield* new Unauthorized({ reason: "admin-only" });
          }
          // Before the token is read and before the cookie is cleared: a cross-site
          // request must not make the browser drop it, session or not.
          if (!fromSameOrigin(request)) return yield* new CrossOrigin();
          const token = sessionToken(request);
          if (token !== null) {
            const ended = yield* Admins.use((admins) => admins.logout(token));
            // Its open streams close now; its jobs carry on.
            if (Option.isSome(ended)) access.end(sessionCaller(ended.value.sessionId));
          }
          set.headers["set-cookie"] = sessionCookie(request, "");
          return { signedOut: true as const };
        }),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
};

/** The key routes, behind the admin session. */
const keyRoutes = (access: Access) =>
  access
    .guarded("admin")
    .get("/keys", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        ApiKeys.use((keys) => keys.list),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post(
      "/keys",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          ApiKeys.use((keys) => keys.create(body.name)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: keyBody },
    )
    .delete("/keys/:name", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        ApiKeys.use((keys) => keys.revoke(params.name)).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new ApiKeyNotFound({ keyName: params.name })),
              onSome: (key) =>
                Effect.sync(() => {
                  // Its open streams close now; its jobs carry on untouched.
                  access.end(keyCaller(key.id));
                  return key;
                }),
            }),
          ),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });

/**
 * Who is calling, and key management, under `/api`.
 *
 * - `GET /api/me`: any caller
 * - `GET /api/keys`, `POST /api/keys`, `DELETE /api/keys/:name`: the admin
 *   session only; a key gets 401, so a leaked key cannot make itself a
 *   replacement
 */
export const accountRoutes = (access: Access) =>
  new Elysia()
    .use(
      access.guarded().get("/me", async ({ request, set, status }) => {
        const result = await access.authorize({ request, set }, "caller", (who) =>
          Effect.succeed<Caller>(
            who.kind === "key"
              ? { kind: "key", name: who.key.name }
              : { kind: "admin", username: who.session.username },
          ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      }),
    )
    // The admin is asked for before the body is validated, so a key gets 401, not 422.
    .use(keyRoutes(access));
