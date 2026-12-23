import { describe, expect, test } from "bun:test";
import { Effect, type Layer, Redacted, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually, type ServerSetup, testServer } from "../../testing.ts";
import { KeysNoDeps, KeyValidation, Keys, restoreKeys, unfinishedBy } from "./Keys.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const keyRow = (name: string) => role("row", { name: new RegExp(`^${name}\\b`) });
const nameField = role("textbox", { name: "Name" });
const more = (name: string) => button(`More actions for ${name}`);
const deleteItem = (name: string) => Locator.inside(keyRow(name), button("Delete…"));

/** Opens a key's row menu and chooses Delete…. */
const clickDelete = (
  page: { click: (target: Locator.Locator) => Effect.Effect<void, unknown> },
  name: string,
) =>
  Effect.gen(function* () {
    yield* page.click(more(name));
    yield* page.click(deleteItem(name));
  });

/** Mounts the page. */
const mount = HtmlPlay.make(Keys, {});

/** Runs `program` with the keys page over the real app in memory, signed in. */
const play = <E>(
  setup: ServerSetup & {
    readonly prepare?: (server: ReturnType<typeof testServer>) => Promise<void>;
  },
  program: (
    server: ReturnType<typeof testServer>,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.prepare) yield* Effect.promise(() => setup.prepare!(server));
      const page = yield* mount;
      yield* eventually(page.expect(role("table")).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

describe("Keys: the list", () => {
  test("shows each key, and no longer lists a deleted one", () =>
    play({ prepare: (server) => server.deleteKey("desktop") }, (_, page) =>
      Effect.gen(function* () {
        yield* page.expect(Locator.inside(keyRow("laptop"), Locator.text("Never"))).toExist();
        yield* page.expect(more("laptop")).toExist();
        yield* page.expect(keyRow("desktop")).toBeAbsent();
        // No revoked state any more: no status column, no "active" count.
        yield* page.expect(Locator.text("Active")).toBeAbsent();
        yield* page.expect(Locator.text("Revoked")).toBeAbsent();
        yield* page.expect(role("heading", { name: "API keys" })).toExist();
        yield* page.expect(Locator.text("1 key", { exact: true })).toExist();
      }),
    ));
});

describe("Keys: a new key", () => {
  test("shows the secret once, with a copy button, then never again", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "Key phone is ready" });
        yield* page.click(button("New key"));
        yield* page.expect(role("dialog", { name: "New key" })).toExist();
        yield* page.type(nameField, "phone");
        yield* page.click(button("Create key"));
        yield* eventually(page.expect(dialog).toExist());
        yield* page
          .expect(Locator.inside(dialog, Locator.text("you will not see it again")))
          .toExist();

        yield* page.click(button("Copy API key"));
        yield* eventually(page.expect(Locator.inside(dialog, role("status"))).toHaveText("Copied"));
        const [copied] = server.state.copied;
        expect(copied).toMatch(/^hk_[A-Za-z0-9_-]{20,}$/);
        yield* page.expect(Locator.inside(dialog, Locator.text(copied!))).toExist();
        // The page's state holds the secret redacted: only the clipboard write opens it.
        expect(JSON.stringify(page.root.model())).not.toContain(copied!);

        yield* page.click(button("Done, I copied it"));
        yield* page.expect(dialog).toBeAbsent();
        yield* page.expect(Locator.text(copied!)).toBeAbsent();
        yield* page.expect(role("dialog", { name: "New key" })).toBeAbsent();
        yield* page.expect(role("status")).toHaveText("Created key phone.");
        yield* eventually(page.expect(more("phone")).toExist());
      }),
    ));

  test("a taken name is refused in plain words", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(button("New key"));
        yield* page.type(nameField, "laptop");
        yield* page.click(button("Create key"));
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText("A key with that name exists already. Pick another name."),
        );
      }),
    ));

  test("a name the server would refuse is caught first, with the rule", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(button("New key"));
        yield* page.type(nameField, "-my laptop");
        yield* page.click(button("Create key"));
        yield* page
          .expect(
            Locator.text(
              "Use letters, digits, dots, dashes or underscores, starting with a letter or digit",
            ),
          )
          .toExist();
        expect(server.requests).not.toContain("POST /api/keys");
      }),
    ));
});

describe("Keys: deleting", () => {
  test("warns how many unfinished downloads the key has, then deletes it", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "Delete laptop?" });
        yield* clickDelete(page, "laptop");
        yield* page.expect(dialog).toExist();
        yield* eventually(
          page
            .expect(
              Locator.inside(
                dialog,
                Locator.text("laptop has 2 unfinished downloads. They will keep running."),
              ),
            )
            .toExist(),
        );
        yield* page.click(button("Keep key"));
        yield* page.expect(dialog).toBeAbsent();
        expect(server.requests).not.toContain("DELETE /api/keys/laptop");

        yield* clickDelete(page, "laptop");
        yield* page.click(button("Delete key"));
        yield* eventually(page.expect(keyRow("laptop")).toBeAbsent());
        expect(server.requests).toContain("DELETE /api/keys/laptop");
        yield* page
          .expect(Locator.text("Deleted laptop. Its downloads carry on and keep its name."))
          .toExist();
      }),
    ));

  test("says one unfinished download in the singular", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* clickDelete(page, "desktop");
        yield* eventually(
          page
            .expect(Locator.text("desktop has 1 unfinished download. It will keep running."))
            .toExist(),
        );
      }),
    ));

  test("gives no warning for a key with nothing running", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* clickDelete(page, "desktop");
        yield* page.expect(role("dialog", { name: "Delete desktop?" })).toExist();
        yield* page.expect(Locator.text("unfinished")).toBeAbsent();
      }),
    ));
});

describe("unfinishedBy", () => {
  test("counts a key's jobs that have not finished, by id", () => {
    const key = { id: 1, name: "laptop", createdAt: "", lastUsedAt: null };
    expect(unfinishedBy(key, EVERY_STATE)).toBe(2);
    expect(unfinishedBy({ ...key, id: 2, name: "desktop" }, EVERY_STATE)).toBe(1);
    expect(unfinishedBy({ ...key, id: 9 }, EVERY_STATE)).toBe(0);
  });
});

describe("Keys: Back and forward", () => {
  const busy = {
    form: KeyValidation.change("name", "phone")(KeyValidation.init({ name: "" })),
    naming: true,
    menuFor: "laptop",
    creating: true,
    created: { name: "phone", secret: Redacted.make("hk_secret") },
    deleting: "laptop",
    notice: { _tag: "Done", text: "Created key phone." } as const,
    now: 5,
  };

  test("brings back the typed name, and nothing pending or open", () => {
    const restored = restoreKeys(busy);
    expect(restored).toMatchObject({
      form: busy.form,
      naming: false,
      menuFor: null,
      creating: false,
      created: null,
      deleting: null,
      notice: { _tag: "Idle" },
      now: 5,
    });
  });

  test("is what the page restores with", () => {
    const { restore } = KeysNoDeps.definition;
    expect(typeof restore).toBe("function");
    if (typeof restore !== "function") return;
    expect(restore(busy, {})).toEqual(restoreKeys(busy));
  });
});
