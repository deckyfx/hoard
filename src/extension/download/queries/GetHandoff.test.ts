import { describe, expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import type { Resolved } from "../../../domain/Resolve.ts";
import { fakeLookup, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { Jobs } from "../../../server/ports/Jobs.ts";
import { TEST_PLUGIN, testRuntime } from "../../../server/testing.ts";
import type { PendingDownload } from "../../shared/Settings.ts";
import { type Setup, testBrowser } from "../../testing.ts";
import { DownloadWindow } from "../components/DownloadWindow.ts";
import { playerIn } from "./GetHandoff.ts";

const PLAYER = "https://player.example/e/abc?x=1";

/** The player's own, as Chrome reports it. */
const PARTITION = { topLevelSite: "https://shows.example", hasCrossSiteAncestor: true };

/** "Send page to Hoard" on a page with a player in a frame of a frame. */
const SHOW: PendingDownload = {
  kind: "page",
  url: "https://shows.example/episode/7",
  pageUrl: "https://shows.example/episode/7",
  frameUrl: null,
  storeId: "0",
  partitionKey: { topLevelSite: "https://shows.example" },
  title: "Episode 7",
  frames: [
    { url: "https://shows.example/episode/7", partitionKey: null },
    { url: "https://ads.example/", partitionKey: { topLevelSite: "https://ads.example" } },
    { url: PLAYER, partitionKey: PARTITION },
  ],
};

describe("a player in a page", () => {
  test("takes the page's place, named after it and embedded by it", () => {
    expect(playerIn(SHOW, TEST_PLUGIN.match)).toEqual({
      kind: "stream",
      url: PLAYER,
      pageUrl: SHOW.pageUrl,
      frameUrl: null,
      storeId: "0",
      partitionKey: PARTITION,
      title: "Episode 7",
    });
  });

  test("is left alone when no plugin is for it, or the page is the player itself", () => {
    const { frames: _, ...page } = SHOW;
    expect(playerIn(SHOW, [])).toEqual(page);
    expect(playerIn(SHOW, ["other.example"])).toEqual(page);
    const itself = { ...page, url: PLAYER, pageUrl: PLAYER };
    expect(
      playerIn({ ...itself, frames: [{ url: PLAYER, partitionKey: null }] }, TEST_PLUGIN.match),
    ).toEqual(itself);
  });

  test("clicked itself, it keeps its own cookie partition", () => {
    const clicked = { ...SHOW, url: PLAYER, frameUrl: PLAYER };
    expect(playerIn(clicked, TEST_PLUGIN.match)).toMatchObject({
      kind: "stream",
      url: PLAYER,
      partitionKey: SHOW.partitionKey,
    });
  });
});

describe("the download window, for a page with a player", () => {
  const open = async (setup: Setup = {}, found: Partial<Resolved> = {}) => {
    const lookup = fakeLookup(() => Effect.succeed({ ...TEST_PAGE, title: "abc", ...found }));
    const browser = testBrowser({
      pending: { p1: SHOW },
      runtime: testRuntime(undefined, undefined, lookup.layer),
      ...setup,
    });
    const jobs = await Effect.runPromise(
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(HtmlLocator.role("button", { name: /^(Download|Start)/ }));
        return yield* Effect.promise(() =>
          browser.runtime.runPromise(Jobs.use((service) => service.list)),
        );
      }).pipe(
        Effect.provide(
          browser.layer.pipe(
            Layer.provideMerge(TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()))),
          ),
        ),
        Effect.scoped,
      ),
    );
    return { asked: lookup.asked, job: jobs[0] };
  };

  test("looks up and downloads the player, under the page's title", async () => {
    const { asked, job } = await open();
    expect(asked).toMatchObject([{ url: PLAYER, referer: "https://shows.example/" }]);
    expect(job).toMatchObject({ url: PLAYER, fileName: "Episode 7" });
  });

  test("a file the plugin found gets the page's title too, and keeps its ending", async () => {
    const { job } = await open({}, { engine: "aria2", suggestedName: "9f3a.mp4", heights: [] });
    expect(job).toMatchObject({ engine: "aria2", fileName: "Episode 7.mp4" });
  });

  test("sends the page as before when nothing in it is for a plugin", async () => {
    const { asked } = await open({
      pending: { p1: { ...SHOW, frames: [{ url: "https://ads.example/", partitionKey: null }] } },
    });
    expect(asked).toMatchObject([{ url: SHOW.url }]);
  });
});
