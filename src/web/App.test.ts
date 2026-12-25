import { describe, expect, test } from "bun:test";
import { Effect, Layer, Redacted, type Scope } from "effect";
import { DEFAULT_PREFS } from "./shell/Preferences.ts";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { LoginLimiter } from "../server/auth/limits.ts";
import { TEST_ADMIN } from "../server/testing.ts";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";
import { SignInFormNoDeps, SignInValidation } from "./session/components/SignIn.ts";
import { EVERY_STATE, eventually, type ServerSetup, testServer } from "./testing.ts";

const role = HtmlLocator.role;
const username = role("textbox", { name: "Username" });
const password = HtmlLocator.label("Password");
const signIn = role("button", { name: "Sign in" });
const alert = role("alert");
const heading = (name: string) => role("heading", { name });

/** Runs `program` against the real app in memory, with the dashboard at `setup.url`. */
const play = <E>(
  setup: ServerSetup & { readonly signedIn?: boolean },
  program: (
    server: ReturnType<typeof testServer>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.promise(() => (setup.signedIn ? server.signIn() : Promise.resolve())).pipe(
      Effect.andThen(program(server)),
      Effect.provide(server.layer),
      Effect.scoped,
    ),
  );
};

/** Mounts the whole dashboard, as the entry module does. */
const mount = HtmlPlay.make(App, Router.props(AppRoute));

/** Fills in the sign-in form and sends it. */
const signInWith = (page: Effect.Success<typeof mount>, user: string, secret: string) =>
  Effect.gen(function* () {
    yield* page.type(username, user);
    yield* page.type(password, secret);
    yield* page.click(signIn);
  });

/** Signs out from the account menu at the foot of the sidebar. */
const signOut = (page: Effect.Success<typeof mount>) =>
  Effect.gen(function* () {
    yield* page.click(role("button", { name: TEST_ADMIN.username }));
    yield* page.click(role("button", { name: "Sign out" }));
  });

/** A limiter that always says to wait, or that is always busy. */
class Throttled extends LoginLimiter {
  override waitSeconds(): number {
    return 90;
  }
}
class Busy extends LoginLimiter {
  override begin(): boolean {
    return false;
  }
}

describe("App: first screen", () => {
  test("without an admin, opens the setup wizard", () =>
    play({ fresh: true }, () =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("Set up Hoard")).toExist());
        yield* eventually(page.expect(username).toBeAbsent());
      }),
    ));

  test("with an admin, asks to sign in, with the right autocomplete", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("Sign in")).toExist());
        yield* eventually(page.expect(username).toHaveAttribute("autocomplete", "username"));
        yield* eventually(
          page.expect(password).toHaveAttribute("autocomplete", "current-password"),
        );
        yield* eventually(page.expect(password).toHaveAttribute("type", "password"));
        yield* page.click(role("button", { name: "Show password" }));
        yield* eventually(page.expect(password).toHaveAttribute("type", "text"));
      }),
    ));

  test("an empty form names what is missing and sends nothing", () =>
    play({}, (server) =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* page.click(signIn);
        yield* eventually(page.expect(Locator.text("Enter your username")).toExist());
        yield* eventually(page.expect(Locator.text("Enter your password")).toExist());
        expect(server.requests.filter((r) => r === "POST /api/login")).toEqual([]);
      }),
    ));
});

describe("App: signing in and out", () => {
  test("a correct sign-in shows the downloads and who is signed in", () =>
    play({ jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* signInWith(page, TEST_ADMIN.username, TEST_ADMIN.password);
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* eventually(page.expect(role("button", { name: TEST_ADMIN.username })).toExist());
        yield* eventually(
          page.expect(role("link", { name: /^All\b/ })).toHaveAttribute("aria-current", "page"),
        );
        expect(server.state.cookie).not.toBeNull();
      }),
    ));

  test("a wrong password says so in plain words", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* signInWith(page, TEST_ADMIN.username, "not the password");
        yield* eventually(page.expect(alert).toHaveText("Wrong username or password."));
        yield* eventually(page.expect(heading("Sign in")).toExist());
      }),
    ));

  test("a throttled sign-in shows how long to wait", () =>
    play({ loginLimiter: new Throttled() }, () =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* signInWith(page, TEST_ADMIN.username, TEST_ADMIN.password);
        yield* eventually(
          page.expect(alert).toHaveText("Too many failed sign-ins. Try again in 1m 30s."),
        );
      }),
    ));

  test("a busy server says to try again shortly", () =>
    play({ loginLimiter: new Busy() }, () =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* signInWith(page, TEST_ADMIN.username, TEST_ADMIN.password);
        yield* eventually(
          page
            .expect(alert)
            .toHaveText("The server is busy checking other sign-ins. Try again in a moment."),
        );
      }),
    ));

  test("signing out ends the session and shows the sign-in form", () =>
    play({ signedIn: true }, (server) =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* signOut(page);
        yield* eventually(page.expect(heading("Sign in")).toExist());
        expect(server.state.cookie).toBeNull();
        expect(server.requests).toContain("POST /api/logout");
      }),
    ));

  test("a sign-in that ends on the server brings the form back, saying why", () =>
    play({ signedIn: true, jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* Effect.promise(() => server.expireSession());
        // The next poll, within a second and a half, gets a 401.
        yield* eventually(page.expect(heading("Sign in")).toExist());
        yield* eventually(
          page.expect(Locator.text("Your sign-in ended. Sign in again to go on.")).toExist(),
        );
      }),
    ));

  test("a 401 from an action also returns to the sign-in form", () =>
    play({ signedIn: true, jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* Effect.promise(() => server.expireSession());
        yield* page.click(role("button", { name: "Pause ubuntu.iso" }));
        yield* eventually(page.expect(heading("Sign in")).toExist());
      }),
    ));
});

describe("App: stored choices across sign-ins", () => {
  test("a shell after signing in again starts from the latest theme, and keeps it", () =>
    play({ signedIn: true, jobs: EVERY_STATE }, (server) =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* page.click(role("button", { name: "Theme: System" }));
        yield* page.click(role("menuitemradio", { name: "Dark" }));
        expect(server.state.prefs.at(-1)).toEqual({
          ...DEFAULT_PREFS,
          theme: "dark",
          collapsed: false,
          folded: [],
        });

        yield* signOut(page);
        yield* eventually(page.expect(heading("Sign in")).toExist());
        yield* signInWith(page, TEST_ADMIN.username, TEST_ADMIN.password);
        yield* eventually(page.expect(role("button", { name: "Theme: Dark" })).toExist());
        // Collapsing writes the theme as it is now, not as it was at start.
        yield* page.click(role("button", { name: "Collapse sidebar" }));
        expect(server.state.prefs.at(-1)).toEqual({
          ...DEFAULT_PREFS,
          theme: "dark",
          collapsed: true,
          folded: [],
        });
      }),
    ));
});

describe("App: polling", () => {
  test(
    "stops once signed out",
    () =>
      play({ signedIn: true, jobs: EVERY_STATE }, (server) =>
        Effect.gen(function* () {
          const page = yield* mount;
          yield* eventually(page.expect(heading("All downloads")).toExist());
          yield* signOut(page);
          yield* eventually(page.expect(heading("Sign in")).toExist());
          const listings = () => server.requests.filter((r) => r === "GET /api/jobs").length;
          const after = listings();
          yield* Effect.promise(() => Bun.sleep(2000));
          expect(listings()).toBe(after);
        }),
      ),
    10_000,
  );
});

describe("App: sections", () => {
  test("the API keys section has its own address", () =>
    play({ signedIn: true, url: "/keys" }, () =>
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("API keys")).toExist());
        yield* eventually(
          page
            .expect(role("link", { name: /^API keys\b/ }))
            .toHaveAttribute("aria-current", "page"),
        );
      }),
    ));
});

describe("App: Back and forward on the sign-in form", () => {
  test("restores the form without a sign-in in flight", () => {
    const { restore } = SignInFormNoDeps.definition;
    expect(typeof restore).toBe("function");
    if (typeof restore !== "function") return;
    const form = SignInValidation.init({ username: "owner", password: Redacted.make("pw") });
    const model = { form, showPassword: false, signingIn: true, error: null };
    expect(restore(model, { expired: false })).toEqual({ ...model, signingIn: false });
  });
});
