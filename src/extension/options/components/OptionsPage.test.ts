import { describe, expect, test } from "bun:test";
import { Effect, Layer, Option, Redacted, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { TEST_KEY, TEST_OTHER_KEY } from "../../../server/testing.ts";
import { ALL_SITES } from "../../shared/url.ts";
import { testBrowser, type Setup } from "../../testing.ts";
import { OptionsPage } from "./OptionsPage.ts";

const role = HtmlLocator.role;
const server = role("textbox", { name: "Server address" });
const key = HtmlLocator.label("API key");
const cookies = role("checkbox", { name: /Send cookies/ });
const save = role("button", { name: "Save" });
const testButton = role("button", { name: "Test connection" });
const status = role("status");

/** Runs a test over a fake browser and the real server app in memory. */
const play = <E>(
  setup: Setup,
  program: (
    browser: ReturnType<typeof testBrowser>,
  ) => Effect.Effect<
    void,
    E,
    Layer.Success<ReturnType<typeof testBrowser>["layer"]> | TestHost.TestHost | Scope.Scope
  >,
) => {
  const browser = testBrowser(setup);
  return Effect.runPromise(
    program(browser).pipe(
      Effect.provide(browser.layer.pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped,
    ),
  );
};

const firstUse: Setup = { settings: null, granted: [] };

describe("OptionsPage", () => {
  test("asks for the server only on first use, with cookies off", () =>
    play(firstUse, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.expect(cookies).toBeChecked(false);
        yield* page.type(server, "https://hoard.example.com/ ");
        yield* page.type(key, TEST_KEY);
        yield* page.click(save);

        yield* page.expect(status).toHaveText("Settings saved.");
        expect(state.requested).toEqual([["https://hoard.example.com/*"]]);
        expect(Option.getOrThrow(state.settings).cookies).toBe(false);
      }),
    ));

  test("asks for the server and all sites when cookies are chosen, then saves", () =>
    play(firstUse, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.click(cookies);
        yield* page.type(server, "https://hoard.example.com/ ");
        yield* page.type(key, TEST_KEY);
        yield* page.click(save);

        yield* page.expect(status).toHaveText("Settings saved.");
        expect(state.requested).toEqual([["https://hoard.example.com/*", ...ALL_SITES]]);
        const saved = Option.getOrThrow(state.settings);
        expect(saved.server).toBe("https://hoard.example.com");
        expect(Redacted.value(saved.apiKey)).toBe(TEST_KEY);
        expect(saved.cookies).toBe(true);
      }),
    ));

  test("keeps cookies off in what is saved when Chrome keeps the grant", () =>
    play({ lingers: true }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.click(cookies);
        yield* page.click(save);

        yield* page.expect(status).toHaveText(/cookies will not be sent/);
        expect(Option.getOrThrow(state.settings).cookies).toBe(false);
      }),
    ));

  test("asks for the server only without cookies, and gives up all sites", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.expect(cookies).toBeChecked();
        yield* page.click(cookies);
        yield* page.type(server, "https://other.example");
        yield* page.click(save);

        yield* page.expect(status).toHaveText("Settings saved.");
        expect(state.requested).toEqual([["https://other.example/*"]]);
        expect(ALL_SITES.some((site) => state.granted.has(site))).toBe(false);
        // The question comes first, while Chrome still counts the click.
        expect(state.permissionCalls.slice(0, 2)).toEqual(["request", "remove"]);
      }),
    ));

  test("does not say saved when access to all sites cannot be taken back", () =>
    play({ keepsAccess: true }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.click(cookies);
        yield* page.type(server, "https://other.example");
        yield* page.click(save);

        yield* page.expect(status).toHaveText("Chrome could not remove the access");
        expect(Option.getOrThrow(state.settings).server).not.toBe("https://other.example");
      }),
    ));

  test("asks again when taking back all sites also took the server", () =>
    play({ granted: ALL_SITES, coverage: true }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.click(cookies);
        yield* page.click(save);

        yield* page.expect(status).toHaveText("Settings saved.");
        // Once on the click, once more after the loss.
        expect(state.requested).toHaveLength(2);
        expect(ALL_SITES.some((site) => state.granted.has(site))).toBe(false);
        expect(state.granted.size).toBe(1);
      }),
    ));

  test("saves nothing when access is refused", () =>
    play({ ...firstUse, grants: false }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.type(server, "https://hoard.example.com");
        yield* page.type(key, TEST_KEY);
        yield* page.click(save);

        yield* page.expect(status).toHaveText(/^Not saved/);
        expect(Option.isNone(state.settings)).toBe(true);
      }),
    ));

  test("shows what is wrong with the fields and asks Chrome nothing", () =>
    play(firstUse, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.click(save);
        yield* page.expect(Locator.text("Enter the server address")).toExist();
        yield* page.expect(Locator.text("Enter an API key")).toExist();
        yield* page.expect(server).toHaveAttributes({ "aria-invalid": "true" });

        yield* page.type(server, "hoard.local:3000");
        yield* page.type(key, "password");
        yield* page.click(testButton);
        yield* page.expect(Locator.text("Start with https")).toExist();
        yield* page.expect(Locator.text("API keys start with hk_")).toExist();
        expect(state.requested).toEqual([]);
      }),
    ));

  test("warns about plain http to another machine", () =>
    play(firstUse, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        const warning = Locator.text("is not encrypted");
        yield* page.type(server, "http://localhost:3000");
        yield* page.expect(warning).toBeAbsent();
        yield* page.type(server, "http://192.168.1.20:3000");
        yield* page.expect(warning).toExist();
      }),
    ));

  test("tests the connection with what is typed", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        yield* page.click(testButton);
        yield* page.expect(status).toHaveText('Connected as key "laptop".');

        yield* page.type(key, TEST_OTHER_KEY);
        yield* page.click(testButton);
        yield* page.expect(status).toHaveText('Connected as key "desktop".');

        yield* page.type(key, "hk_wrong");
        yield* page.click(testButton);
        yield* page.expect(status).toHaveText("Missing, unknown or revoked API key");
        // Testing saves nothing.
        expect(Redacted.value(Option.getOrThrow(state.settings).apiKey)).toBe(TEST_KEY);
      }),
    ));

  test("hides the key until asked", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        const show = role("button", { name: "Show API key" });
        yield* page.expect(key).toHaveAttributes({ type: "password" });
        yield* page.click(show);
        yield* page.expect(key).toHaveAttributes({ type: "text" });
        yield* page.expect(show).toHaveAttributes({ "aria-pressed": "true" });
      }),
    ));

  test("shows the key's toggle as an icon, and the commits as icon and text", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        const show = role("button", { name: "Show API key" });
        yield* page.expect(show).toHaveAttribute("title", "Show API key");
        yield* page.expect(Locator.inside(show, Locator.tag("svg"))).toExist();
        for (const button of [save, testButton]) {
          yield* page.expect(button).toHaveAttribute("title", false);
          yield* page.expect(Locator.inside(button, Locator.tag("svg"))).toExist();
        }
        yield* page.expect(save).toHaveAttribute("type", "submit");
        yield* page.expect(save).toHaveAttribute("aria-busy", false);
      }),
    ));

  test("links to the dashboard's API keys page on the server in the form", () =>
    play(firstUse, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, {});
        const link = role("link", { name: "API keys (opens in a new tab)" });
        yield* page.expect(link).toBeAbsent();
        yield* page.type(server, "https://hoard.example.com/?view=all#top ");
        yield* page.expect(link).toHaveAttributes({
          href: "https://hoard.example.com/keys",
          target: "_blank",
        });
      }),
    ));
});
