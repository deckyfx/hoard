import { describe, expect, test } from "bun:test";
import { Effect, type Layer, Redacted, type Scope } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { Admins } from "../../../server/ports/Admins.ts";
import { TEST_ADMIN } from "../../../server/testing.ts";
import { App } from "../../App.ts";
import { AppRoute } from "../../routes.ts";
import { eventually, type ServerSetup, testServer } from "../../testing.ts";
import { AccountValidation, keyFromFragment, Setup, SetupKeyValidation } from "./Setup.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const heading = (name: string) => role("heading", { name });
const keyField = HtmlLocator.label("Setup key");
const username = HtmlLocator.label("Username");
const password = HtmlLocator.label("Password");
const confirm = HtmlLocator.label("Repeat the password");
const keyName = HtmlLocator.label("Key name");
const alert = role("alert");

const ADMIN = { username: "owner", password: "correct horse battery" } as const;

/** Mounts the whole dashboard, as the entry module does. */
const mount = HtmlPlay.make(App, Router.props(AppRoute));
/** Mounts the wizard alone, to read its own Model. */
const mountSetup = HtmlPlay.make(Setup, {});

type Server = ReturnType<typeof testServer>;
type Page = Effect.Success<typeof mount>;
/** What the steps below use of a page, so the wizard alone fits too. */
type Steps = Pick<Page, "type" | "click" | "expect">;

/** Runs `program` against the real app in memory. */
const play = <E>(
  setup: ServerSetup,
  program: (
    server: Server,
    page: Page,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      const page = yield* mount;
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The address bar of the test Router. */
const address = Effect.gen(function* () {
  const router = yield* Router.Router;
  return `${router.location().url}${router.location().hash}`;
});

/** Pastes the key and goes to step 2. */
const enterKey = (page: Steps, key: string) =>
  Effect.gen(function* () {
    yield* eventually(page.expect(heading("Set up Hoard")).toExist());
    yield* page.type(keyField, key);
    yield* page.click(button("Next: admin account"));
    yield* eventually(page.expect(heading("Create the admin account")).toExist());
  });

/** Fills in the account and sends it. */
const createAccount = (page: Steps, account: { username: string; password: string } = ADMIN) =>
  Effect.gen(function* () {
    yield* page.type(username, account.username);
    yield* page.type(password, account.password);
    yield* page.type(confirm, account.password);
    yield* page.click(button("Create admin account"));
  });

describe("Setup wizard: the steps", () => {
  test("walks all four steps, signs in, shows the extension key once and opens the dashboard", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, server.setupKey);
        yield* page.expect(heading("Create the admin account")).toBeFocused();
        yield* createAccount(page);

        // Step 3: the cookie from step 2 signs the key request, with no second sign-in.
        yield* eventually(page.expect(heading("A key for your browser")).toExist());
        expect(server.requests).toContain("POST /api/setup");
        expect(server.requests).not.toContain("POST /api/login");
        yield* page.expect(keyName).toHaveValue("browser");
        yield* page.click(button("Make key"));
        yield* eventually(page.expect(Locator.text("you will not see it again")).toExist());
        expect(server.requests).toContain("POST /api/keys");
        yield* page.expect(Locator.text("http://localhost")).toExist();

        yield* page.click(button("Copy API key"));
        yield* page.click(button("Copy server address"));
        yield* eventually(page.expect(role("status")).toHaveCount(2));
        const [secret, origin] = server.state.copied;
        expect(secret).toMatch(/^hk_[A-Za-z0-9_-]{20,}$/);
        expect(origin).toBe("http://localhost");
        yield* page.expect(Locator.text(secret!)).toExist();
        // The secret goes with its step.
        yield* page.click(button("I copied them, continue"));
        yield* page.expect(heading("Hoard is ready")).toExist();
        yield* page.expect(Locator.text(secret!)).toBeAbsent();
        yield* page.expect(Locator.text("owner")).toExist();
        yield* page.expect(Locator.text("browser")).toExist();

        yield* page.click(button("Open the dashboard"));
        yield* eventually(page.expect(heading("All downloads")).toExist());
        expect(yield* address).toBe("/");
        // Signed in by the wizard's own session: the account menu names the admin.
        yield* page.expect(role("button", { name: "owner" })).toExist();
      }),
    ));

  test("the progress indicator names the step and marks the finished ones", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        const progress = role("navigation", { name: "Setup progress" });
        yield* eventually(
          page.expect(Locator.inside(progress, Locator.text("Step 1 of 4"))).toExist(),
        );
        yield* page
          .expect(Locator.inside(progress, Locator.attr("aria-current", "step")))
          .toHaveText("Setup key");
        yield* enterKey(page, server.setupKey);
        yield* page.expect(Locator.inside(progress, Locator.text("Step 2 of 4"))).toExist();
        yield* page.expect(Locator.inside(progress, Locator.text("(done)"))).toExist();
      }),
    ));

  test("Skip makes no key and says so at the end", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, server.setupKey);
        yield* createAccount(page);
        yield* eventually(page.expect(heading("A key for your browser")).toExist());
        yield* page.click(button("Skip for now"));
        yield* page.expect(heading("Hoard is ready")).toExist();
        yield* page
          .expect(Locator.text("skipped. Make one any time on the API keys page."))
          .toExist();
        expect(server.requests).not.toContain("POST /api/keys");
      }),
    ));

  test("Back returns to the key step with the key still there", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, server.setupKey);
        yield* page.click(button("Back"));
        yield* page.expect(heading("Set up Hoard")).toExist();
        yield* page.expect(keyField).toHaveValue(server.setupKey);
      }),
    ));

  test("each step's form names what is missing and sends nothing", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(heading("Set up Hoard")).toExist());
        yield* page.click(button("Next: admin account"));
        yield* eventually(page.expect(Locator.text("Paste the setup key")).toExist());
        yield* enterKey(page, server.setupKey);

        yield* page.click(button("Create admin account"));
        yield* eventually(page.expect(Locator.text("Choose a username")).toExist());
        yield* page.expect(Locator.text("Choose a password")).toExist();
        yield* page.type(username, "has space");
        yield* page.type(password, "short");
        yield* page.type(confirm, "different");
        yield* page.click(button("Create admin account"));
        yield* eventually(page.expect(Locator.text("Use letters, digits")).toExist());
        yield* page.expect(Locator.text("Use at least 8 characters")).toExist();
        yield* page.expect(Locator.text("The passwords do not match")).toExist();
        expect(server.requests).not.toContain("POST /api/setup");
      }),
    ));

  test("the password fields can be shown and hidden, and ask for a new password", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, server.setupKey);
        yield* page.expect(username).toHaveAttribute("autocomplete", "username");
        yield* page.expect(password).toHaveAttribute("autocomplete", "new-password");
        yield* page.expect(confirm).toHaveAttribute("autocomplete", "new-password");
        yield* page.expect(password).toHaveAttribute("type", "password");
        yield* page.click(button("Show passwords"));
        yield* page.expect(password).toHaveAttribute("type", "text");
        yield* page.expect(confirm).toHaveAttribute("type", "text");
      }),
    ));
});

describe("Setup wizard: the key from the address", () => {
  test("#key= fills the key field, and the fragment leaves the address bar", () =>
    play({ fresh: true, url: (key) => `/setup#key=${key}` }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(keyField).toHaveValue(server.setupKey));
        yield* page.expect(Locator.text("Filled in from the link")).toExist();
        expect(yield* address).toBe("/setup");
        yield* page.click(button("Next: admin account"));
        yield* eventually(page.expect(heading("Create the admin account")).toExist());
        yield* createAccount(page);
        yield* eventually(page.expect(heading("A key for your browser")).toExist());
      }),
    ));

  test("reads the key out of a fragment", () => {
    expect(keyFromFragment("#key=abc_-123")).toBe("abc_-123");
    expect(keyFromFragment("#other=1&key=k")).toBe("k");
    expect(keyFromFragment("#key=")).toBeNull();
    expect(keyFromFragment("")).toBeNull();
    expect(keyFromFragment("#section")).toBeNull();
  });
});

describe("Setup wizard: refusals", () => {
  test("a wrong key returns to step 1 with a plain message, then the right one works", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, "not-the-key");
        yield* createAccount(page);
        yield* eventually(page.expect(heading("Set up Hoard")).toExist());
        yield* page.expect(alert).toHaveText(/That is not the setup key this server printed/);
        yield* page.expect(keyField).toHaveValue("");
        yield* page.expect(heading("Set up Hoard")).toBeFocused();

        yield* page.type(keyField, server.setupKey);
        yield* page.click(button("Next: admin account"));
        yield* eventually(page.expect(heading("Create the admin account")).toExist());
        // The username stays, the passwords do not.
        yield* page.expect(username).toHaveValue(ADMIN.username);
        yield* page.expect(password).toHaveValue("");
        yield* page.type(password, ADMIN.password);
        yield* page.type(confirm, ADMIN.password);
        yield* page.click(button("Create admin account"));
        yield* eventually(page.expect(heading("A key for your browser")).toExist());
      }),
    ));

  test("a session lost during the wizard: sign in again lands on the dashboard, not a new wizard", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, server.setupKey);
        yield* createAccount(page);
        yield* eventually(page.expect(heading("A key for your browser")).toExist());
        // The session ends on the server, as an expiry would; the page still holds its cookie.
        yield* Effect.promise(() => server.expireSession());
        yield* page.click(button("Make key"));
        yield* eventually(page.expect(heading("Sign in")).toExist());
        yield* page.expect(heading("Set up Hoard")).toBeAbsent();

        yield* page.type(username, ADMIN.username);
        yield* page.type(HtmlLocator.label("Password"), ADMIN.password);
        yield* page.click(button("Sign in"));
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* page.expect(heading("Set up Hoard")).toBeAbsent();
        yield* page.expect(heading("Create the admin account")).toBeAbsent();
        expect(yield* address).toBe("/");
      }),
    ));

  test("after a refused key the field is invalid and described by the server's message too", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(heading("Set up Hoard")).toExist());
        // Before any refusal: the hint and the field's own error, not a server message.
        yield* page.expect(keyField).toHaveAttribute("aria-describedby", /setup_19_key_19_error$/);
        yield* enterKey(page, "not-the-key");
        yield* createAccount(page);
        yield* eventually(page.expect(alert).toHaveText(/not the setup key/));
        yield* page.expect(keyField).toHaveAttribute("aria-invalid", "true");
        // The alert has an id, and the field names it (the Html layer escapes `-` in ids as `_19_`).
        yield* page.expect(alert).toHaveAttribute("id", /setup_19_key_19_server_19_error$/);
        yield* page
          .expect(keyField)
          .toHaveAttribute(
            "aria-describedby",
            /setup_19_key_19_hint \S*setup_19_key_19_error \S*setup_19_key_19_server_19_error$/,
          );
        // The right key clears the refusal, and with it the reference.
        yield* page.type(keyField, server.setupKey);
        yield* page.click(button("Next: admin account"));
        yield* eventually(page.expect(heading("Create the admin account")).toExist());
      }),
    ));

  test("an admin made elsewhere meanwhile: says so, then shows the sign-in form", () =>
    play({ fresh: true, url: "/setup" }, (server, page) =>
      Effect.gen(function* () {
        yield* enterKey(page, server.setupKey);
        yield* Effect.promise(() =>
          server.runtime.runPromise(
            Admins.use((admins) => admins.set("other", "another password")),
          ),
        );
        yield* createAccount(page);
        yield* eventually(page.expect(heading("Sign in")).toExist());
        expect(yield* address).toBe("/");
        expect(server.requests.filter((request) => request === "POST /api/setup")).toHaveLength(1);
      }),
    ));
});

describe("Setup wizard: which page shows", () => {
  test("without an admin, any path opens the wizard and the address becomes /setup", () =>
    play({ fresh: true, url: "/keys" }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(heading("Set up Hoard")).toExist());
        yield* eventually(
          Effect.gen(function* () {
            expect(yield* address).toBe("/setup");
          }),
        );
      }),
    ));

  test("with an admin, /setup goes to the sign-in form, and to the dashboard when signed in", async () => {
    await play({ url: "/setup" }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(heading("Sign in")).toExist());
        yield* eventually(
          Effect.gen(function* () {
            expect(yield* address).toBe("/");
          }),
        );
      }),
    );
    const server = testServer({ url: "/setup" });
    await server.signIn();
    await Effect.runPromise(
      Effect.gen(function* () {
        const page = yield* mount;
        yield* eventually(page.expect(heading("All downloads")).toExist());
        yield* eventually(
          Effect.gen(function* () {
            expect(yield* address).toBe("/");
          }),
        );
        expect(TEST_ADMIN.username).toBe("owner");
      }).pipe(Effect.provide(server.layer), Effect.scoped),
    );
  });
});

describe("Setup wizard: what its Model holds", () => {
  test("the key, the passwords and the extension key stay out of the state, and leave it when done", () => {
    const server = testServer({ fresh: true, url: "/setup" });
    return Effect.runPromise(
      Effect.gen(function* () {
        const page = yield* mountSetup;
        /** The state as it would be written to history or a log. */
        const state = () => JSON.stringify(page.root.model());
        yield* enterKey(page, server.setupKey);
        expect(state()).not.toContain(server.setupKey);
        yield* page.type(username, ADMIN.username);
        yield* page.type(password, ADMIN.password);
        yield* page.type(confirm, ADMIN.password);
        expect(state()).not.toContain(ADMIN.password);
        yield* page.click(button("Create admin account"));
        yield* eventually(page.expect(heading("A key for your browser")).toExist());
        // The key and passwords left the Model once they had done their job.
        const model = page.root.model()!;
        const typed = SetupKeyValidation.validate(model.keyForm).fields.setupKey.value;
        const fields = AccountValidation.validate(model.account).fields;
        expect(Redacted.value(typed)).toBe("");
        expect(Redacted.value(fields.password.value)).toBe("");
        expect(Redacted.value(fields.confirm.value)).toBe("");

        yield* page.click(button("Make key"));
        yield* eventually(page.expect(Locator.text("you will not see it again")).toExist());
        const made = page.root.model()?.made;
        expect(made).toBeTruthy();
        expect(state()).not.toContain(Redacted.value(made!.secret));
        yield* page.click(button("I copied them, continue"));
        yield* page.expect(heading("Hoard is ready")).toExist();
        expect(page.root.model()?.made).toBeNull();
      }).pipe(Effect.provide(server.layer), Effect.scoped),
    );
  });
});
