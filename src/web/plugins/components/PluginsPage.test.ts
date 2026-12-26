import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { PluginPreview } from "../../../domain/Plugin.ts";
import { TEST_MARKET_PLUGIN, TEST_PLUGIN } from "../../../server/testing.ts";
import { eventually, type ServerSetup, testServer } from "../../testing.ts";
import { InstallPlugin, ReadPlugin, SwitchPlugin } from "../commands.ts";
import { PluginsMessage } from "./model.ts";
import { PluginsPage, PluginsPageNoDeps, restorePlugins } from "./PluginsPage.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const card = (name: string) => role("region", { name });
const inCard = (name: string, locator: Locator.Locator) => Locator.inside(card(name), locator);
const inDialog = (locator: Locator.Locator) => Locator.inside(role("dialog"), locator);
const address = role("textbox", { name: "GitHub address" });
const { name: PLAYER, source: SOURCE } = TEST_PLUGIN;
const CLIPS = TEST_MARKET_PLUGIN.name;

type Server = ReturnType<typeof testServer>;

/** Runs `program` against the real app in memory, signed in. */
const run = <E>(
  setup: ServerSetup,
  program: (server: Server) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.promise(() => server.signIn()).pipe(
      Effect.andThen(program(server)),
      Effect.provide(server.layer),
      Effect.scoped,
    ),
  );
};

const scene = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

const PREVIEW: PluginPreview = {
  source: SOURCE ?? "",
  tag: "v1.0.0",
  latest: true,
  id: TEST_PLUGIN.id,
  name: PLAYER,
  version: "1.0.0",
  description: null,
  match: TEST_PLUGIN.match,
  digest: "digest of 1.0.0",
  installed: "1.0.0",
  added: [],
};

describe("the Plugins page", () => {
  test("shows what is installed; updates it, takes it back, turns it off and removes it", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(PluginsPage, { view: "installed" });
        yield* eventually(page.expect(inCard(PLAYER, Locator.text("1.0.0"))).toExist());
        yield* page.expect(inCard(PLAYER, Locator.text("*.player.example"))).toExist();

        yield* page.click(inCard(PLAYER, button("Check for updates")));
        yield* eventually(
          page.expect(role("heading", { name: `Change ${PLAYER} from 1.0.0 to 1.1.0?` })).toExist(),
        );
        // The site it was not for before stands out, before anything is installed.
        yield* page.expect(inDialog(Locator.text("new", { exact: false }))).toExist();
        expect(server.requests).not.toContain("POST /api/plugins");
        yield* page.click(inDialog(button("Update")));
        yield* eventually(page.expect(inCard(PLAYER, Locator.text("1.1.0"))).toExist());

        yield* page.click(inCard(PLAYER, button("Go back to 1.0.0")));
        yield* eventually(page.expect(Locator.text(`${PLAYER} is back on 1.0.0.`)).toExist());

        const use = role("switch", { name: `Use ${PLAYER}` });
        yield* eventually(page.expect(use).toBeDisabled(false));
        yield* page.click(use);
        yield* eventually(page.expect(use).toBeChecked(false));

        yield* page.click(button(`Remove ${PLAYER}`));
        yield* page.click(inDialog(button("Remove")));
        yield* eventually(page.expect(Locator.text("No plugins yet")).toExist());
        yield* page
          .expect(role("link", { name: "Open the plugin market" }))
          .toHaveAttribute("href", "/settings/plugins/market");
      }),
    ));

  test("installs from an address, and says at the field what is wrong with one", () =>
    run({ plugins: [] }, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(PluginsPage, { view: "installed" });
        yield* eventually(page.expect(address).toExist());
        yield* page.click(button("Continue"));
        yield* page.expect(address).toHaveAttribute("aria-invalid", "true");
        yield* page.type(address, "https://a.example/x");
        yield* page.expect(role("alert")).toHaveText("");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(role("alert")).toHaveText("No plugin found there."));

        yield* page.type(address, ` https://github.com/${TEST_MARKET_PLUGIN.source} `);
        yield* page.click(button("Continue"));
        yield* eventually(
          page.expect(role("heading", { name: `Install ${CLIPS} 0.3.0?` })).toExist(),
        );
        yield* page.click(inDialog(button("Install plugin")));
        yield* eventually(page.expect(card(CLIPS)).toExist());
        yield* page.expect(address).toHaveValue("");
      }),
    ));

  test("a check that finds nothing newer says so and asks nothing", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PluginsPageNoDeps, { view: "installed" });
        s.loaded("plugins", [TEST_PLUGIN])
          .click(inCard(PLAYER, button("Check for updates")))
          .expectExact(ReadPlugin.make({ address: SOURCE ?? "" }))
          .expect(inCard(PLAYER, button("Checking…")))
          .toBeDisabled()
          .resolve(
            ReadPlugin,
            PluginsMessage.SucceededRead({ address: SOURCE ?? "", preview: PREVIEW }),
          )
          .expect(role("dialog"))
          .toBeAbsent()
          .expect(role("status"))
          .toHaveText(`${PLAYER} is up to date: 1.0.0 is the newest release.`);
      }),
    ));

  test("a refused install stays in its dialog, and one left running is told on the page", () =>
    scene(
      Effect.gen(function* () {
        const refused = PluginsMessage.FailedInstall({ status: 422, reason: "It does not run." });
        const s = yield* HtmlScene.make(PluginsPageNoDeps, { view: "installed" });
        s.loaded("plugins", [TEST_PLUGIN])
          .click(inCard(PLAYER, button("Check for updates")))
          .resolve(
            ReadPlugin,
            PluginsMessage.SucceededRead({
              address: SOURCE ?? "",
              preview: { ...PREVIEW, version: "2.0.0", tag: "v2.0.0" },
            }),
          )
          .click(inDialog(button("Update")))
          .expectExact(
            InstallPlugin.make({ source: SOURCE ?? "", tag: "v2.0.0", digest: PREVIEW.digest }),
          )
          .resolve(InstallPlugin, refused)
          .expect(inDialog(role("status")))
          .toHaveText("It does not run.")
          .click(inDialog(button("Update")))
          .expectExact(
            InstallPlugin.make({ source: SOURCE ?? "", tag: "v2.0.0", digest: PREVIEW.digest }),
          )
          .keepPending(InstallPlugin)
          .click(inDialog(button("Cancel")))
          .expect(role("dialog"))
          .toBeAbsent()
          .resolve(InstallPlugin, refused)
          .expect(role("status"))
          .toHaveText("It does not run.");
      }),
    ));

  test("a switch sends the opposite of what is shown", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PluginsPageNoDeps, { view: "installed" });
        s.loaded("plugins", [{ ...TEST_PLUGIN, enabled: false }])
          .click(role("switch", { name: `Use ${PLAYER}` }))
          .expectExact(SwitchPlugin.make({ id: TEST_PLUGIN.id, enabled: true }))
          .resolve(
            SwitchPlugin,
            PluginsMessage.FailedChange({ id: TEST_PLUGIN.id, status: 502, reason: "No space." }),
          )
          .expect(role("status"))
          .toHaveText("No space.");
      }),
    ));

  test("Back brings back the address typed, and nothing that was running", () => {
    expect(
      restorePlugins({
        address: "a/b",
        addressError: "No.",
        reading: "a/b",
        offer: PREVIEW,
        installing: true,
        offerError: null,
        removing: { id: "x", name: "X" },
        changing: { id: "x", action: "back" },
        notice: { tone: "info", text: "x" },
      }),
    ).toMatchObject({ address: "a/b", reading: null, offer: null, installing: false });
  });
});

describe("the Plugin market", () => {
  test("says which are installed, and installs the others", () =>
    run({}, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(PluginsPage, { view: "market" });
        yield* eventually(
          page.expect(inCard(PLAYER, Locator.text("Installed", { exact: false }))).toExist(),
        );
        yield* page.expect(inCard(PLAYER, button("Install"))).toBeAbsent();
        yield* page.click(inCard(CLIPS, button("Install")));
        yield* eventually(page.expect(inDialog(button("Install plugin"))).toExist());
        yield* page.expect(inDialog(Locator.text("clips.example"))).toExist();
        yield* page.click(inDialog(button("Install plugin")));
        yield* eventually(page.expect(inCard(CLIPS, button("Install"))).toBeAbsent());
        yield* page.expect(inCard(CLIPS, Locator.text("0.3.0", { exact: false }))).toExist();
      }),
    ));

  test("Refresh has the list read again", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(PluginsPage, { view: "market" });
        yield* eventually(page.expect(card(CLIPS)).toExist());
        expect(server.requests).not.toContain("POST /api/plugins/market/refresh");
        yield* page.click(button("Refresh the list"));
        yield* eventually(page.expect(Locator.text("This is the newest list.")).toExist());
        expect(server.requests).toContain("POST /api/plugins/market/refresh");
      }),
    ));

  test("says when the list may be old, also after a refresh that got no answer", () =>
    run({ market: { current: false } }, () =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(PluginsPage, { view: "market" });
        const old = Locator.text("this may not be the newest list", { exact: false });
        yield* eventually(page.expect(old).toExist());
        yield* page.click(button("Refresh the list"));
        yield* eventually(
          page.expect(Locator.text("this is the list from before", { exact: false })).toExist(),
        );
      }),
    ));
});
