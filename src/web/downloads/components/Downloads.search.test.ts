/** The downloads page: the search field. */
import { describe, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { button, jobRows, play, row, search } from "../testing.ts";

describe("Downloads: search", () => {
  test("filters as you type, by name, host, tag and creator", () =>
    play(
      {
        jobs: [
          ...EVERY_STATE,
          job({
            id: "tagged",
            url: "https://cdn.example.org/a/b.mp3",
            fileName: "song.mp3",
            tags: ["music"],
          }),
        ],
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(jobRows).toHaveCount(6));
          yield* page.type(search, "UBUNTU");
          yield* page.expect(jobRows).toHaveCount(1);
          yield* page.expect(row("ubuntu.iso")).toExist();
          yield* page.type(search, "cdn.example.org");
          yield* page.expect(row("song.mp3")).toExist();
          yield* page.type(search, "music");
          yield* page.expect(jobRows).toHaveCount(1);
          yield* page.type(search, "laptop");
          yield* page.expect(jobRows).toHaveCount(2);
          yield* page
            .expect(Locator.text("2 items · 4.0 GiB total · 1 downloading matching “laptop”"))
            .toExist();
        }),
    ));

  test("says when nothing matches, and clears", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.type(search, "nothing like this");
        yield* page.expect(Locator.text("No downloads match “nothing like this”.")).toExist();
        yield* page.click(button("Clear search"));
        yield* page.expect(search).toHaveValue("");
        yield* page.expect(jobRows).toHaveCount(5);
        yield* page.expect(search).toBeFocused();
      }),
    ));

  test("/ and Ctrl+K go to the search field", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.press("/");
        yield* page.expect(search).toBeFocused();
        yield* page.blur(search);
        yield* page.press("k", { ctrl: true });
        yield* page.expect(search).toBeFocused();
      }),
    ));
});
