/** The downloads page: the server away, and polling. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator, TestHost } from "effect/ui/testing";

import { EVERY_STATE, eventually } from "../../testing.ts";
import { button, jobRows, listings, play } from "../testing.ts";

describe("Downloads: the server", () => {
  test("unreachable: a banner, and the old list stays", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(6));
        server.state.offline = true;
        yield* page.click(button("Refresh the list"));
        yield* eventually(
          page
            .expect(Locator.text("Can't reach the server. These may be out of date; trying again…"))
            .toExist(),
        );
        yield* page.expect(jobRows).toHaveCount(6);
        // When the list shown was fetched stays said.
        yield* page.expect(Locator.text("Updated ", { exact: false })).toExist();
        server.state.offline = false;
        yield* page.click(button("Refresh the list"));
        yield* eventually(
          page
            .expect(Locator.text("Can't reach the server. These may be out of date; trying again…"))
            .toBeAbsent(),
        );
      }),
    ));

  test(
    "asks again while visible, and stops while the tab is hidden",
    () =>
      play({ jobs: EVERY_STATE }, (server, page) =>
        Effect.gen(function* () {
          const before = listings(server);
          yield* Effect.promise(() => Bun.sleep(1800));
          expect(listings(server)).toBeGreaterThan(before);

          yield* TestHost.setVisible(false);
          yield* Effect.promise(() => Bun.sleep(100));
          const hidden = listings(server);
          yield* Effect.promise(() => Bun.sleep(2000));
          expect(listings(server)).toBe(hidden);

          // Back in view, the stale list is fetched at once; a step lets TestHost run it.
          yield* TestHost.setVisible(true);
          yield* eventually(page.expect(jobRows).toHaveCount(6));
          yield* Effect.promise(() => Bun.sleep(100));
          expect(listings(server)).toBeGreaterThan(hidden);
        }),
      ),
    15_000,
  );
});
