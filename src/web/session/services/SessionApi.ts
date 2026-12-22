import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { ApiClient } from "../../../client/ApiClient.ts";
import { ApiError } from "../../../domain/ApiError.ts";
import { formatDuration } from "../../shared/format.ts";
import { type Explain, request } from "../../shared/request.ts";

/** Where the dashboard stands with the server. */
export const SessionState = UiSchema.TaggedEnum({
  /** Nobody can sign in yet: the owner must make an admin on the server. */
  NoAdmin: {},
  SignedOut: {},
  SignedIn: { username: Schema.String },
});

/** Decoded form of {@link SessionState}. */
export type SessionState = typeof SessionState.Type;

/** What a refused sign-in means. */
const explainSignIn: Explain = ({ status, retryAfterSeconds }) => {
  if (status === 401) return "Wrong username or password.";
  if (status === 429) {
    return retryAfterSeconds === null
      ? "The server is busy checking other sign-ins. Try again in a moment."
      : `Too many failed sign-ins. Try again in ${formatDuration(retryAfterSeconds, "en")}.`;
  }
  if (status === 422) return "Enter a username and a password.";
  return null;
};

/** Sign-in, sign-out and who is signed in, through Eden. */
export class SessionApi extends Context.Service<
  SessionApi,
  {
    /**
     * `GET /api/me`, then `GET /api/auth` when nobody is signed in. A key
     * counts as signed out: the dashboard runs on the admin sign-in only.
     */
    readonly current: Effect.Effect<SessionState, ApiError>;
    /** `POST /api/login`: the server sets the session cookie. Returns the username. */
    signIn(username: string, password: Redacted.Redacted<string>): Effect.Effect<string, ApiError>;
    /** `POST /api/logout`. Already signed out counts as success. */
    readonly signOut: Effect.Effect<void, ApiError>;
  }
>()("hoard/web/SessionApi") {
  /** Implementation over the Eden client. */
  static readonly layer = Layer.effect(
    SessionApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;

      const signedOut: Effect.Effect<SessionState, ApiError> = request(() =>
        client.api.auth.get(),
      ).pipe(
        Effect.map(({ adminConfigured }) =>
          adminConfigured ? SessionState.SignedOut() : SessionState.NoAdmin(),
        ),
      );

      const current = request(() => client.api.me.get()).pipe(
        Effect.flatMap((me) =>
          me.kind === "admin"
            ? Effect.succeed<SessionState>(SessionState.SignedIn({ username: me.username }))
            : signedOut,
        ),
        Effect.catchIf(
          (error: ApiError) => error.status === 401,
          () => signedOut,
        ),
      );

      return {
        current,
        signIn: (username, password) =>
          request(
            () => client.api.login.post({ username, password: Redacted.value(password) }),
            explainSignIn,
          ).pipe(Effect.map((signedIn) => signedIn.username)),
        signOut: request(() => client.api.logout.post()).pipe(
          Effect.asVoid,
          Effect.catchIf(
            (error: ApiError) => error.status === 401,
            () => Effect.void,
          ),
        ),
      };
    }),
  );
}
