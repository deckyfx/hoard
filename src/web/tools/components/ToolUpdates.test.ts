import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ApiError } from "../../../domain/ApiError.ts";
import type { Job } from "../../../domain/Job.ts";
import type { ToolInfo } from "../../../domain/Tools.ts";
import { TEST_LATEST, TEST_TOOLS } from "../../../server/testing.ts";
import { eventually, job, type ServerSetup, testServer } from "../../testing.ts";
import { CheckTool, RecheckEjs, RemoveUpdate, SaveEjs, UpdateTool } from "../commands.ts";
import { ToolsMessage } from "./model.ts";
import { ToolsPage, ToolsPageNoDeps } from "./ToolsPage.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const card = (name: string) => role("region", { name });
const YTDLP = "Streaming sites: yt-dlp";
const DENO = "EJS engine, fallback: Deno";
const inCard = (name: string, locator: Locator.Locator) => Locator.inside(card(name), locator);

const [aria2, ytdlp, ffmpeg, quickjs, deno] = TEST_TOOLS as [
  ToolInfo,
  ToolInfo,
  ToolInfo,
  ToolInfo,
  ToolInfo,
];

/** yt-dlp after a check found a newer nightly. */
const checked: ToolInfo = { ...ytdlp, latest: TEST_LATEST.ytdlp };

/** yt-dlp updated from the Tools page. */
const updated: ToolInfo = {
  ...checked,
  version: TEST_LATEST.ytdlp.version,
  source: "data",
  release: { tag: TEST_LATEST.ytdlp.version, publishedAt: TEST_LATEST.ytdlp.publishedAt },
  updatedAt: "2026-12-24T10:01:00Z",
};

/** Deno installed and working. */
const denoReady: ToolInfo = {
  ...deno,
  version: "2.9.10",
  status: "ok",
  reason: null,
  installed: true,
  release: { tag: "v2.9.10", publishedAt: "2026-12-22T15:00:04Z" },
  updatedAt: "2026-12-24T10:01:00Z",
};

const scene = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

/** The page with the EJS choice saved as QuickJS-NG and `jobs` as the downloads. */
const page = (jobs: ReadonlyArray<Job> = []) =>
  HtmlScene.make(ToolsPageNoDeps, {}).pipe(
    Effect.map((s) => s.loaded("ejs", { engine: "quickjs" }).loaded("jobs", jobs)),
  );

describe("Tools: checking for updates", () => {
  test("Check for updates asks the server, then the card offers the newer release", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [ytdlp])
          .expect(inCard(YTDLP, button("Update to 2026.12.24.000101")))
          .toBeAbsent()
          .click(inCard(YTDLP, button("Check for updates")))
          .expectExact(CheckTool.make({ id: "ytdlp" }))
          .expect(inCard(YTDLP, button("Checking…")))
          .toBeDisabled()
          .resolve(CheckTool, ToolsMessage.SucceededCheck({ tool: checked }))
          .loaded("tools", [checked])
          .expect(inCard(YTDLP, Locator.attr("data-latest")))
          .toHaveText("2026.12.24.000101 available, published 2026-12-24.")
          .expect(inCard(YTDLP, button("Update to 2026.12.24.000101")))
          .toExist();
      }),
    ));

  test("a release no newer than the copy in use says so, and offers no update", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [
          { ...ytdlp, latest: { ...TEST_LATEST.ytdlp, publishedAt: "2026-12-22T23:34:13Z" } },
        ])
          .expect(inCard(YTDLP, Locator.attr("data-latest")))
          .toHaveText("Up to date.")
          .expect(inCard(YTDLP, Locator.text("Update to", { exact: false })))
          .toBeAbsent();
      }),
    ));

  test("a refused check says why on its card", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [ytdlp])
          .click(inCard(YTDLP, button("Check for updates")))
          .resolve(
            CheckTool,
            ToolsMessage.FailedCheck({ id: "ytdlp", status: 502, reason: "GitHub answered 500." }),
          )
          .expect(inCard(YTDLP, role("status")))
          .toHaveText("GitHub answered 500.");
      }),
    ));
});

describe("Tools: what could not be read", () => {
  test("downloads not known yet are not none: the update says so and still offers the restart", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ToolsPageNoDeps, {});
        s.loaded("ejs", { engine: "quickjs" })
          .loadFailed("jobs", new ApiError({ status: 500, reason: "Down." }))
          .loaded("tools", [checked])
          .click(inCard(YTDLP, button("Update to 2026.12.24.000101")))
          .expect(Locator.text("Hoard can't tell right now", { exact: false }))
          .toExist()
          .expect(role("checkbox", { name: "Restart running downloads after the update" }))
          .toExist();
      }),
    ));

  test("a saved EJS choice that cannot be read says why, and can be asked for again", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ToolsPageNoDeps, {});
        s.loaded("jobs", [])
          .loaded("tools", [quickjs, deno])
          .loadFailed("ejs", new ApiError({ status: 500, reason: "Storage is unavailable." }))
          .expect(Locator.text("Storage is unavailable."))
          .toExist()
          .click(button("Try again"))
          .expectExact(RecheckEjs.make())
          .resolve(RecheckEjs, Component.noop);
      }),
    ));
});

describe("Tools: updating", () => {
  test("Update asks first, naming the running downloads that keep the old version", () =>
    scene(
      Effect.gen(function* () {
        const running = [
          job({ id: "a", state: "downloading", engine: "ytdlp" }),
          job({ id: "b", state: "post-processing", engine: "ytdlp" }),
          job({ id: "d", state: "resolving", engine: "ytdlp" }),
          job({ id: "c", state: "paused", engine: "ytdlp" }),
          // A plain file uses none of these programs.
          job({ id: "e", state: "downloading", engine: "aria2" }),
          // Only being looked up yet: its download starts with the new version.
          job({ id: "f", state: "resolving", engine: "auto" }),
        ];
        const s = yield* page(running);
        const dialog = role("dialog", { name: "Update yt-dlp to 2026.12.24.000101?" });
        s.loaded("tools", [checked])
          .click(inCard(YTDLP, button("Update to 2026.12.24.000101")))
          .expect(dialog)
          .toExist()
          .expect(
            Locator.inside(
              dialog,
              Locator.text("3 running downloads keep the old version until they restart."),
            ),
          )
          .toExist()
          .expect(role("checkbox", { name: "Restart running downloads after the update" }))
          .toBeChecked(false)
          .click(role("checkbox", { name: "Restart running downloads after the update" }))
          .expect(role("checkbox", { name: "Restart running downloads after the update" }))
          .toBeChecked()
          .click(Locator.inside(dialog, button("Update")))
          .expectExact(
            UpdateTool.make({ id: "ytdlp", version: "2026.12.24.000101", restartRunning: true }),
          )
          .expect(inCard(YTDLP, button("Updating…")))
          .toBeDisabled()
          .resolve(
            UpdateTool,
            ToolsMessage.SucceededUpdate({ id: "ytdlp", updated: { tool: updated, restarted: 2 } }),
          )
          .loaded("tools", [updated])
          .expect(inCard(YTDLP, role("status")))
          .toHaveText(
            "yt-dlp 2026.12.24.000101 is in use for downloads that start from now on. Restarted 2 running downloads.",
          )
          .expect(inCard(YTDLP, Locator.text("Updated 2026-12-24")))
          .toExist();
      }),
    ));

  test("Not now updates nothing; with nothing running there is no restart to offer", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [checked])
          .click(inCard(YTDLP, button("Update to 2026.12.24.000101")))
          .expect(Locator.text("keep the old version", { exact: false }))
          .toBeAbsent()
          .expect(role("checkbox"))
          .toBeAbsent()
          .click(button("Not now"))
          .expect(role("dialog"))
          .toBeAbsent();
      }),
    ));

  test("a failed update says why on its card", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [checked])
          .click(inCard(YTDLP, button("Update to 2026.12.24.000101")))
          .click(Locator.inside(role("dialog"), button("Update")))
          .resolve(
            UpdateTool,
            ToolsMessage.FailedUpdate({
              id: "ytdlp",
              status: 502,
              reason: "The download did not match its checksum.",
            }),
          )
          .expect(inCard(YTDLP, role("status")))
          .toHaveText("The download did not match its checksum.");
      }),
    ));

  test("an updated program can go back to the image's copy", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [updated])
          .click(inCard(YTDLP, button("Use the image's version")))
          .expectExact(RemoveUpdate.make({ id: "ytdlp" }))
          .resolve(RemoveUpdate, ToolsMessage.SucceededRemoveUpdate({ tool: ytdlp }))
          .loaded("tools", [ytdlp])
          .expect(inCard(YTDLP, role("status")))
          .toHaveText("Using the image's yt-dlp again, for downloads that start from now on.")
          .expect(inCard(YTDLP, Locator.text("From the Hoard image")))
          .toExist();
      }),
    ));

  test("an update older than the image's copy is named as unused", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [
          { ...quickjs, unusedUpdate: { tag: "v0.18.0", publishedAt: "2026-11-01T00:00:00Z" } },
        ])
          .expect(
            Locator.text(
              "An update from 2026-11-01 (v0.18.0) is older than the image's copy and is not used.",
              { exact: false },
            ),
          )
          .toExist()
          .click(button("Remove the older update"))
          .expectExact(RemoveUpdate.make({ id: "quickjs" }))
          .resolve(RemoveUpdate, ToolsMessage.SucceededRemoveUpdate({ tool: quickjs }));
      }),
    ));

  test("aria2 and a program set by its variable offer no update", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [aria2, { ...ffmpeg, source: "env", updatable: false, release: null }])
          .expect(button("Check for updates"))
          .toBeAbsent()
          .expect(Locator.text("Set by FFMPEG_PATH, so Hoard does not update it."))
          .toExist()
          .expect(Locator.text("Updated with the Hoard image."))
          .toExist();
      }),
    ));
});

describe("Tools: Deno and the EJS choice", () => {
  const choice = role("region", { name: "EJS engine in use" });
  const denoRadio = role("radio", { name: "Deno, installed from this page" });

  test("Deno not installed offers Install at once, and cannot be chosen yet", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [quickjs, deno])
          .expect(inCard(DENO, Locator.text("Not installed")))
          .toHaveCount(3)
          .expect(inCard(DENO, role("alert")))
          .toBeAbsent()
          .expect(denoRadio)
          .toBeDisabled()
          .expect(Locator.inside(choice, Locator.text("Install Deno below to choose it.")))
          .toExist()
          .click(inCard(DENO, button("Install Deno")))
          .expectExact(UpdateTool.make({ id: "deno", version: null, restartRunning: false }))
          .expect(role("dialog"))
          .toBeAbsent()
          .expect(inCard(DENO, button("Installing…")))
          .toBeDisabled()
          .resolve(
            UpdateTool,
            ToolsMessage.SucceededUpdate({
              id: "deno",
              updated: { tool: denoReady, restarted: 0 },
            }),
          )
          .loaded("tools", [quickjs, denoReady])
          .expect(inCard(DENO, role("status")))
          .toHaveText(
            "Deno 2.9.10 is installed. Downloads that start from now on use it when it is chosen above.",
          )
          .expect(denoRadio)
          .toBeDisabled(false);
      }),
    ));

  test("the choice sits between the two engines' cards, and is saved by Save", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [aria2, quickjs, denoReady])
          .expect(role("heading", { level: 2 }))
          .toHaveCount(4)
          .expect(role("radio", { name: "QuickJS-NG, from the image" }))
          .toBeChecked()
          .expect(Locator.inside(choice, button("Save")))
          .toBeDisabled()
          .click(denoRadio)
          .expect(denoRadio)
          .toBeChecked()
          .click(Locator.inside(choice, button("Save")))
          .expectExact(SaveEjs.make({ engine: "deno" }))
          .resolve(SaveEjs, ToolsMessage.SucceededSaveEjs({ setting: { engine: "deno" } }))
          .loaded("ejs", { engine: "deno" })
          .expect(Locator.inside(choice, role("status")))
          .toHaveText("Saved: Deno. Downloads take it as they start.")
          .expect(inCard(DENO, button("Remove Deno")))
          .toExist();
      }),
    ));

  test("Remove takes Deno away", () =>
    scene(
      Effect.gen(function* () {
        const s = yield* page();
        s.loaded("tools", [quickjs, denoReady])
          .click(inCard(DENO, button("Remove Deno")))
          .expectExact(RemoveUpdate.make({ id: "deno" }))
          .resolve(RemoveUpdate, ToolsMessage.SucceededRemoveUpdate({ tool: deno }))
          .loaded("tools", [quickjs, deno])
          .expect(inCard(DENO, role("status")))
          .toHaveText("Removed Deno. YouTube's challenge code runs in QuickJS-NG.");
      }),
    ));
});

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

describe("Tools: against the server", () => {
  test("check, update and go back reach the server's routes", () =>
    run({}, (server) =>
      Effect.gen(function* () {
        const page = yield* HtmlPlay.make(ToolsPage, {});
        yield* eventually(page.expect(inCard(YTDLP, button("Check for updates"))).toExist());
        yield* page.click(inCard(YTDLP, button("Check for updates")));
        yield* eventually(
          page.expect(inCard(YTDLP, button("Update to 2026.12.24.000101"))).toExist(),
        );
        yield* page.click(inCard(YTDLP, button("Update to 2026.12.24.000101")));
        yield* page.click(Locator.inside(role("dialog"), button("Update")));
        yield* eventually(page.expect(inCard(YTDLP, Locator.text("Updated 2026-12-24"))).toExist());
        yield* page.click(inCard(YTDLP, button("Use the image's version")));
        yield* eventually(
          page.expect(inCard(YTDLP, Locator.text("From the Hoard image"))).toExist(),
        );
        expect(server.requests).toContain("POST /api/tools/ytdlp/check");
        expect(server.requests).toContain("POST /api/tools/ytdlp/update");
        expect(server.requests).toContain("DELETE /api/tools/ytdlp/override");
        expect(server.requests).toContain("GET /api/tools/ejs");
      }),
    ));
});
