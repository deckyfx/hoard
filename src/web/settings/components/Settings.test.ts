import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { version } from "../../../../package.json" with { type: "json" };
import { EVERY_STATE, eventually, type ServerSetup, testServer } from "../../testing.ts";
import { Settings } from "./Settings.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const off = role("radio", { name: "Off" });
const limited = role("radio", { name: "Limit each download to" });
const speed = role("textbox", { name: "Speed" });
const unit = role("combobox", { name: "Unit" });
const summary = (text: string) => Locator.text(text);

type Server = ReturnType<typeof testServer>;

/** Mounts the page. */
const mount = HtmlPlay.make(Settings, {});

/** Runs `program` with the Settings page over the real app in memory, signed in. */
const play = <E>(
  setup: ServerSetup & { readonly prepare?: (server: Server) => Promise<void> },
  program: (
    server: Server,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.prepare) yield* Effect.promise(() => setup.prepare!(server));
      const page = yield* mount;
      yield* eventually(page.expect(role("heading", { name: "Settings", level: 1 })).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The limit the server holds now, read as another tab would. */
const savedLimit = (server: Server) =>
  Effect.promise(async () => {
    const response = await server.app.handle(
      new Request("http://hoard.test/api/settings", {
        headers: { cookie: server.state.cookie ?? "" },
      }),
    );
    const body: { readonly downloadSpeedLimit: number | null } = await response.json();
    return body.downloadSpeedLimit;
  });

describe("Settings: the speed limit", () => {
  test("starts Off, says what it applies to, and a preset fills the form until Save", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(summary("Speed limit: Off")).toExist());
        yield* page.expect(off).toBeChecked(true);
        yield* page
          .expect(
            Locator.text("Applies to each download on its own, as it starts or resumes.", {
              exact: false,
            }),
          )
          .toExist();
        yield* page.click(button("1 MiB/s"));
        yield* page.expect(limited).toBeChecked(true);
        yield* page.expect(speed).toHaveValue("1");
        yield* page.expect(unit).toHaveValue("MiB");
        yield* page.expect(button("1 MiB/s")).toHaveAttribute("aria-pressed", "true");
        // A preset fills the form; only Save sends it.
        expect(server.requests).not.toContain("PUT /api/settings");

        yield* page.click(button("Save"));
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText("Saved. Each download is limited to 1 MiB/s as it starts or resumes."),
        );
        expect(yield* savedLimit(server)).toBe(1024 ** 2);
        yield* eventually(page.expect(summary("Speed limit: 1 MiB/s")).toExist());
      }),
    ));

  test("takes a typed number in either unit, and Off turns it off", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.type(speed, "64");
        yield* page.change(unit, "KiB");
        yield* page.expect(limited).toBeChecked(true);
        yield* page.click(button("Save"));
        yield* eventually(
          Effect.flatMap(savedLimit(server), (limit) =>
            Effect.sync(() => expect(limit).toBe(65536)),
          ),
        );

        yield* page.type(speed, "1.5");
        yield* page.change(unit, "MiB");
        yield* page.click(button("Save"));
        yield* eventually(page.expect(summary("Speed limit: 1.5 MiB/s")).toExist());
        expect(yield* savedLimit(server)).toBe(1572864);

        yield* page.click(off);
        yield* page.click(button("Save"));
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText("Saved. Downloads are no longer limited as they start or resume."),
        );
        expect(yield* savedLimit(server)).toBeNull();
      }),
    ));

  test("a wrong number says what is wrong in plain words, and nothing is sent", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.type(speed, "0.5");
        yield* page.change(unit, "KiB");
        yield* page.click(button("Save"));
        yield* page.expect(Locator.text("Use at least 1 KiB/s.")).toExist();
        yield* page.expect(speed).toHaveAttribute("aria-invalid", "true");
        expect(server.requests).not.toContain("PUT /api/settings");
        // Fixing it clears the error as it is typed.
        yield* page.type(speed, "2");
        yield* page.expect(Locator.text("Use at least 1 KiB/s.")).toBeAbsent();
        yield* page.expect(speed).toHaveAttribute("aria-invalid", false);
      }),
    ));

  test("starts from the limit the server has", () =>
    play({ prepare: (server) => server.setLimit(256 * 1024) }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(limited).toBeChecked(true));
        yield* page.expect(speed).toHaveValue("256");
        yield* page.expect(unit).toHaveValue("KiB");
        yield* page.expect(summary("Speed limit: 256 KiB/s")).toExist();
      }),
    ));

  test("a save the server fails says so in plain words", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        server.state.fail.set("/api/settings", 500);
        yield* page.click(button("5 MiB/s"));
        yield* page.click(button("Save"));
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText("The server hit an unexpected error. Its log has the details."),
        );
        server.state.fail.clear();
      }),
    ));
});

describe("Settings: applying to running downloads", () => {
  test("restarts the running ones and says how many", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(button("Apply to running downloads now"));
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText("Restarted 1 running download. Each continues from its partial file."),
        );
        expect(server.requests).toContain("POST /api/settings/apply");
      }),
    ));

  test("says so when nothing was running", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(button("Apply to running downloads now"));
        yield* eventually(
          page.expect(role("status")).toHaveText("No download was running, so none was restarted."),
        );
      }),
    ));
});

describe("Settings: About", () => {
  test("names the version the server runs", () =>
    play({}, (_, page) =>
      eventually(page.expect(Locator.attr("data-version")).toHaveText(`Hoard v${version}`)),
    ));
});
