import { describe, expect, test } from "bun:test";
import { Effect, Layer, Option, Redacted, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { DEFAULT_CAPTURE_RULES } from "../../../domain/captureMatch.ts";
import { Settings } from "../../../server/ports/Settings.ts";
import { TEST_KEY, TEST_OTHER_KEY } from "../../../server/testing.ts";
import { ALL_SITES } from "../../shared/url.ts";
import { SAVED, testBrowser, type Setup } from "../../testing.ts";
import { PROJECT_URL } from "../../../ui/ProjectLink.ts";
import { OptionsPage } from "./OptionsPage.ts";

const role = HtmlLocator.role;
const server = role("textbox", { name: "Server address" });
const key = HtmlLocator.label("API key");
const cookies = role("switch", { name: "Send cookies" });
const streams = role("switch", { name: "Find streams" });
const save = role("button", { name: "Save" });
const testButton = role("button", { name: "Test connection" });
const status = role("status", { name: "Connection" });
const reset = role("button", { name: "Reset to defaults" });

/** The installed extension's version, as the entry module reads it from the manifest. */
const PROPS = { extensionVersion: "0.1.0" };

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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(cookies);
        yield* page.click(save);

        yield* page.expect(status).toHaveText(/cookies will not be sent/);
        expect(Option.getOrThrow(state.settings).cookies).toBe(false);
      }),
    ));

  test("asks for the server only without cookies, and gives up all sites", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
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
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        const link = role("link", { name: "API keys (opens in a new tab)" });
        yield* page.expect(link).toBeAbsent();
        yield* page.type(server, "https://hoard.example.com/?view=all#top ");
        yield* page.expect(link).toHaveAttributes({
          href: "https://hoard.example.com/keys",
          target: "_blank",
        });
      }),
    ));

  test("links to the project's source code", () =>
    play(firstUse, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page
          .expect(role("link", { name: "Hoard on GitHub (opens in a new tab)" }))
          .toHaveAttributes({ href: PROJECT_URL, target: "_blank" });
      }),
    ));

  test("is titled Hoard Extension Settings, in the tab and the heading", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(role("heading", { name: "Hoard Extension Settings" })).toExist();
        expect(page.root.head<{ readonly title?: string }>().title).toBe(
          "Hoard Extension Settings",
        );
      }),
    ));

  test("Send cookies is a switch: a checkbox announced as on or off, described by its row", () =>
    play(firstUse, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(cookies).toHaveAttributes({ type: "checkbox", role: "switch" });
        yield* page.expect(cookies).toHaveAttribute("aria-describedby", /cookies.*hint/);
        yield* page.expect(cookies).toBeChecked(false);
        yield* page.click(cookies);
        yield* page.expect(cookies).toBeChecked();
        yield* page.click(cookies);
        yield* page.expect(cookies).toBeChecked(false);
      }),
    ));

  test("resets to defaults after asking: forgets everything and gives back all sites", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        const dialog = role("dialog", { name: "Reset to defaults?" });
        yield* page.click(reset);
        yield* page.expect(dialog).toExist();
        // Keeping is the safe answer, and changes nothing.
        yield* page.click(role("button", { name: "Keep settings" }));
        expect(Option.isSome(state.settings)).toBe(true);

        yield* page.click(reset);
        yield* page.click(role("button", { name: "Reset" }));
        yield* page.expect(status).toHaveText("Settings reset to defaults.");
        expect(Option.isNone(state.settings)).toBe(true);
        expect(ALL_SITES.some((site) => state.granted.has(site))).toBe(false);
        expect(state.granted.has("http://localhost/*")).toBe(false);
        expect(state.granted.size).toBe(0);
        // Nothing to ask Chrome for: giving back needs no click.
        expect(state.requested).toEqual([]);
        // The form starts over, blank.
        yield* page.expect(server).toHaveValue("");
        yield* page.expect(key).toHaveValue("");
        yield* page.expect(cookies).toBeChecked(false);
        yield* page.expect(Locator.text("No server set")).toExist();
      }),
    ));

  test("gives back access to both the server and all sites, in one call", () =>
    play({ granted: [...ALL_SITES, "http://localhost/*"] }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(reset);
        yield* page.click(role("button", { name: "Reset" }));
        yield* page.expect(status).toHaveText("Settings reset to defaults.");
        expect(state.permissionCalls).toEqual(["remove"]);
        expect(state.granted.size).toBe(0);
        expect(Option.isNone(state.settings)).toBe(true);
      }),
    ));

  test("gives back a host the settings never saved, such as one Test connection was granted", () =>
    play({ granted: ["https://other.example.com/*"] }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(reset);
        yield* page.click(role("button", { name: "Reset" }));
        yield* page.expect(status).toHaveText("Settings reset to defaults.");
        expect(state.granted.size).toBe(0);
        expect(Option.isNone(state.settings)).toBe(true);
      }),
    ));

  test("resets without asking Chrome when it lists no access", () =>
    play({ granted: [] }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(reset);
        yield* page.click(role("button", { name: "Reset" }));
        yield* page.expect(status).toHaveText("Settings reset to defaults.");
        expect(state.permissionCalls).toEqual([]);
        expect(Option.isNone(state.settings)).toBe(true);
      }),
    ));

  test("also gives back the server when all sites covered it", () =>
    play({ granted: ALL_SITES, coverage: true }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(reset);
        yield* page.click(role("button", { name: "Reset" }));
        yield* page.expect(status).toHaveText("Settings reset to defaults.");
        expect(state.granted.size).toBe(0);
        expect(Option.isNone(state.settings)).toBe(true);
      }),
    ));

  test("keeps the settings, and says so, when Chrome does not give access back", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        for (const [setup, why] of [
          // Chrome answers no.
          [{ declines: true }, /^Not reset: Chrome kept its access/],
          // Chrome answers yes, and keeps the grant.
          [{ lingers: true }, /^Not reset: Chrome kept its access/],
          // Chrome fails.
          [{ keepsAccess: true }, "Not reset: Chrome could not remove the access"],
        ] as const) {
          yield* Effect.promise(() =>
            play(setup, ({ state }) =>
              Effect.gen(function* () {
                const page = yield* HtmlPlay.make(OptionsPage, PROPS);
                yield* page.click(reset);
                yield* page.click(role("button", { name: "Reset" }));
                yield* page.expect(status).toHaveText(why);
                // Still saved: nothing is forgotten while Chrome keeps access.
                expect(Option.getOrThrow(state.settings).server).toBe("http://localhost");
                yield* page.expect(server).toHaveValue("http://localhost");
              }),
            ),
          );
        }
      }),
    ));

  test("shows the extension's version and the connected server's", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(Locator.text("v0.1.0")).toHaveCount(2);
        yield* page.expect(Locator.text("update the")).toBeAbsent();
      }),
    ));

  test("notes when the extension and the server differ", () =>
    play({}, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, { extensionVersion: "0.2.0" });
        yield* page.expect(Locator.text("v0.2.0")).toExist();
        yield* page
          .expect(Locator.text("The extension is 0.2.0, the server 0.1.0: update the server."))
          .toExist();
      }),
    ));

  test("shows no server version without a server, or when it can't be reached", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        for (const [setup, why] of [
          [firstUse, "No server set"],
          [{ unreachable: true }, "Not connected"],
        ] as const) {
          yield* Effect.promise(() =>
            play(setup, () =>
              Effect.gen(function* () {
                const page = yield* HtmlPlay.make(OptionsPage, PROPS);
                yield* page.expect(Locator.text(why)).toExist();
                yield* page.expect(Locator.text("v0.1.0")).toHaveCount(1);
              }),
            ),
          );
        }
      }),
    ));

  test("while the server is asked again after a save, says nothing about the old one", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        const dashboard = role("button", { name: "Open Dashboard" });
        yield* page.expect(Locator.text("v0.1.0")).toHaveCount(2);
        state.stalls = true;
        yield* page.type(server, "https://other.example");
        yield* page.click(save);
        yield* page.expect(status).toHaveText("Settings saved.");
        // The version was the old server's: the new one has not answered.
        yield* page.expect(Locator.text("Checking…")).toExist();
        yield* page.expect(Locator.text("v0.1.0")).toHaveCount(1);
        // The dashboard needs only what is saved.
        yield* page.expect(dashboard).toHaveAttribute("aria-disabled", false);
        yield* page.click(dashboard);
        expect(state.tabs).toEqual(["https://other.example/"]);
      }),
    ));

  test("after the first save, does not say there is no server while it is asked", () =>
    play({ ...firstUse, stalls: true }, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(Locator.text("No server set")).toExist();
        yield* page.type(server, "https://hoard.example.com");
        yield* page.type(key, TEST_KEY);
        yield* page.click(save);
        yield* page.expect(status).toHaveText("Settings saved.");
        yield* page.expect(Locator.text("Checking…")).toExist();
        yield* page.expect(Locator.text("No server set")).toBeAbsent();
        yield* page.expect(Locator.text("Save a server address first")).toBeAbsent();
      }),
    ));

  test("opens the saved server's dashboard, and waits for one to be saved", () =>
    play(firstUse, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        const dashboard = role("button", { name: "Open Dashboard" });
        yield* page.expect(dashboard).toHaveAttributes({ "aria-disabled": "true" });
        yield* page.expect(Locator.text("Save a server address first")).toExist();
        // Typing is not saving: the dashboard follows what is saved.
        yield* page.type(server, "https://hoard.example.com");
        yield* page.type(key, TEST_KEY);
        yield* page.expect(dashboard).toHaveAttributes({ "aria-disabled": "true" });
        yield* page.click(save);
        yield* page.expect(status).toHaveText("Settings saved.");
        yield* page.expect(dashboard).toHaveAttribute("aria-disabled", false);
        yield* page.click(dashboard);
        expect(state.tabs).toEqual(["https://hoard.example.com/"]);
      }),
    ));

  test("Find streams asks for access as it is turned on, and gives it back as it is turned off", () =>
    play({ settings: { ...SAVED, cookies: false }, granted: [] }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(streams).toBeChecked(false);
        yield* page.click(streams);
        yield* page.expect(streams).toBeChecked();
        expect(state.features.streams).toBe(true);
        expect(state.requested).toEqual([ALL_SITES]);

        yield* page.click(streams);
        yield* page.expect(streams).toBeChecked(false);
        expect(ALL_SITES.some((site) => state.granted.has(site))).toBe(false);
      }),
    ));

  test("Find streams and Send cookies share access to all sites: each keeps it for the other", () =>
    play({ features: { streams: true } }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        const all = () => ALL_SITES.every((site) => state.granted.has(site));
        // Cookies go, and streams still need it.
        yield* page.click(cookies);
        yield* page.click(save);
        yield* page.expect(status).toHaveText("Settings saved.");
        expect(all()).toBe(true);
        // Cookies are back, so turning streams off leaves it.
        yield* page.click(cookies);
        yield* page.click(save);
        yield* page.expect(status).toHaveText("Settings saved.");
        yield* page.click(streams);
        yield* page.expect(streams).toBeChecked(false);
        expect(all()).toBe(true);
      }),
    ));

  test("Find streams stays off when Chrome is not allowed to", () =>
    play({ granted: [], grants: false }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(streams);
        yield* page.expect(Locator.text("Not turned on", { exact: false })).toExist();
        yield* page.expect(streams).toBeChecked(false);
        expect(state.features.streams).toBe(false);
      }),
    ));
});

describe("Capture downloads", () => {
  const downloads = role("switch", { name: "Capture downloads" });
  const only = role("switch", { name: "Capture only with the key" });
  const bypass = role("combobox", { name: "Bypass key" });

  test("asks for sites and downloads at once, and gives both back", () =>
    play({ settings: { ...SAVED, cookies: false }, granted: [] }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(bypass).toBeDisabled();
        yield* page.click(downloads);
        yield* page.expect(downloads).toBeChecked();
        expect(state.requested).toEqual([ALL_SITES]);
        expect(state.apis.has("downloads")).toBe(true);
        // Another feature joins, then this one goes: the sites stay, for the other.
        yield* page.click(streams);
        yield* page.expect(streams).toBeChecked();
        yield* page.click(downloads);
        yield* page.expect(downloads).toBeChecked(false);
        expect(state.apis.has("downloads")).toBe(false);
        expect(ALL_SITES.every((site) => state.granted.has(site))).toBe(true);
      }),
    ));

  test("only with the key needs a key", () =>
    play({ features: { downloads: true } }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(bypass).toHaveValue("alt");
        yield* page.click(only);
        yield* page.expect(only).toBeChecked();
        yield* page.change(bypass, "none");
        yield* page.expect(only).toBeChecked(false);
        yield* page.expect(only).toBeDisabled();
        expect(state.features).toMatchObject({ bypassKey: "none", onlyWithKey: false });
      }),
    ));

  test("a reset turns it off and forgets the rules", () =>
    play(
      { features: { downloads: true }, rules: { ...DEFAULT_CAPTURE_RULES, fileTypes: ["zip"] } },
      ({ state }) =>
        Effect.gen(function* () {
          const page = yield* HtmlPlay.make(OptionsPage, PROPS);
          yield* page.click(reset);
          yield* page.click(role("button", { name: "Reset" }));
          yield* page.expect(status).toHaveText("Settings reset to defaults.");
          yield* page.expect(downloads).toBeChecked(false);
          expect(state.apis.has("downloads")).toBe(false);
          expect(state.rules).toEqual(DEFAULT_CAPTURE_RULES);
        }),
    ));
});

describe("Download button on videos", () => {
  const onVideos = role("switch", { name: "Download button on videos" });
  const small = role("switch", { name: "Small button" });
  const always = role("switch", { name: "Always show the button" });

  test("asks for all sites alone, and its looks wait for it", () =>
    play({ settings: { ...SAVED, cookies: false }, granted: [] }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(small).toBeDisabled();
        yield* page.expect(always).toBeDisabled();
        yield* page.click(onVideos);
        yield* page.expect(onVideos).toBeChecked();
        expect(state.requested).toEqual([ALL_SITES]);
        expect(state.apis.has("downloads")).toBe(false);
        // Seen all the time, until chosen otherwise.
        yield* page.expect(always).toBeChecked();
        yield* page.click(always);
        yield* page.click(small);
        yield* page.expect(small).toBeChecked();
        expect(state.features).toMatchObject({
          button: true,
          smallButton: true,
          buttonAlways: false,
        });
        yield* page.click(onVideos);
        yield* page.expect(onVideos).toBeChecked(false);
        expect(ALL_SITES.some((site) => state.granted.has(site))).toBe(false);
      }),
    ));
});

describe("Capture rules", () => {
  const types = role("textbox", { name: "File types to capture" });
  const said = role("status", { name: "Capture rules" });
  const sync = role("button", { name: "Sync from Hoard" });

  test("are changed here, for this browser", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.type(types, "zip !");
        yield* page.click(role("button", { name: "Save rules" }));
        yield* page.expect(Locator.text('"!" is not a file extension, such as zip.')).toExist();
        expect(state.rules).toEqual(DEFAULT_CAPTURE_RULES);
        yield* page.type(types, "zip .rar");
        yield* page.click(role("button", { name: "Save rules" }));
        yield* page.expect(said).toHaveText("Saved in this browser.");
        expect(state.rules.fileTypes).toEqual(["zip", "rar"]);
        yield* page.expect(types).toHaveValue("ZIP RAR");
      }),
    ));

  test("Sync from Hoard copies the server's", () =>
    play({ rules: { ...DEFAULT_CAPTURE_RULES, fileTypes: ["zip"] } }, ({ state, runtime }) =>
      Effect.gen(function* () {
        const kept = { ...DEFAULT_CAPTURE_RULES, fileTypes: ["iso"], minimumKB: 100 };
        yield* Effect.promise(() =>
          runtime.runPromise(Settings.use((settings) => settings.setCaptureRules(kept))),
        );
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(types).toHaveValue("ZIP");
        yield* page.click(sync);
        yield* page.expect(said).toHaveText("Copied from Hoard, and saved.");
        expect(state.rules).toEqual(kept);
        yield* page.expect(types).toHaveValue("ISO");
      }),
    ));

  test("Sync from Hoard says why it could not, and keeps the rules", () =>
    play({ settings: null }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(sync);
        yield* page.expect(said).toHaveText(/save the server address/);
        expect(state.rules).toEqual(DEFAULT_CAPTURE_RULES);
      }),
    ));

  test("a reset drops what was typed", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.type(types, "iso");
        yield* page.click(reset);
        yield* page.click(role("button", { name: "Reset" }));
        yield* page.expect(status).toHaveText("Settings reset to defaults.");
        yield* page
          .expect(types)
          .toHaveValue(DEFAULT_CAPTURE_RULES.fileTypes.join(" ").toUpperCase());
        expect(state.rules).toEqual(DEFAULT_CAPTURE_RULES);
      }),
    ));
});

describe("Download window", () => {
  const notify = role("switch", { name: "Notify when finished" });
  const close = role("switch", { name: "Close when finished" });

  test("closing by itself needs nothing from Chrome", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.expect(close).toBeChecked(false);
        yield* page.click(close);
        yield* page.expect(close).toBeChecked();
        expect(state.features.closeWhenDone).toBe(true);
        expect(state.requested).toEqual([]);
      }),
    ));

  test("notifications are asked for when turned on, and given back when turned off", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(notify);
        yield* page.expect(notify).toBeChecked();
        // No site is part of the question.
        expect(state.requested).toEqual([[]]);
        expect(state.apis.has("notifications")).toBe(true);
        yield* page.click(notify);
        yield* page.expect(notify).toBeChecked(false);
        expect(state.apis.has("notifications")).toBe(false);
      }),
    ));

  test("a refusal is told in the card of the switch", () =>
    play({ grants: false }, ({ state }) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page.click(notify);
        yield* page
          .expect(
            Locator.inside(
              role("region", { name: "Download window" }),
              Locator.text("Not turned on", { exact: false }),
            ),
          )
          .toExist();
        yield* page.expect(notify).toBeChecked(false);
        expect(state.features.notify).toBe(false);
      }),
    ));

  test("switches that can't be read can't be changed: that would turn the others off", () =>
    play({ featuresUnreadable: true }, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(OptionsPage, PROPS);
        yield* page
          .expect(Locator.text("Chrome could not read these switches", { exact: false }))
          .toExist();
        yield* page.expect(close).toBeDisabled();
        yield* page.expect(streams).toBeDisabled();
      }),
    ));
});
