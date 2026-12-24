/** The downloads page: the add dialog, and focus after it closes. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { Jobs } from "../../../server/ports/Jobs.ts";

import { EVERY_STATE, eventually } from "../../testing.ts";
import {
  addDialog,
  address,
  button,
  currentRoute,
  fileName,
  inRow,
  jobRows,
  play,
  playApp,
  role,
  row,
  search,
  tags,
} from "../testing.ts";

/** The top bar's Add URL; a phone layout has a floating one too. */
const addUrl = Locator.inside(Locator.className("top-bar"), button("Add URL"));

describe("Downloads: adding a link", () => {
  test("Add URL opens the dialog; it adds, closes, and lights up the new row", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(button("Add URL"));
        yield* page.expect(addDialog).toExist();
        yield* page.type(address, "https://example.com/files/big.iso");
        yield* page.type(fileName, "renamed.iso");
        yield* page.type(tags, " linux, iso ,linux,");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        yield* eventually(page.expect(row("renamed.iso")).toExist());
        yield* page.expect(row("renamed.iso")).toHaveAttribute("data-new", "");
        yield* page.expect(inRow("renamed.iso", Locator.text("from dashboard"))).toExist();
        yield* page.expect(inRow("renamed.iso", Locator.text("linux"))).toExist();
        yield* page.expect(inRow("renamed.iso", Locator.text("iso"))).toExist();
        yield* page.expect(Locator.text("Added renamed.iso.")).toExist();
        expect(server.requests).toContain("POST /api/jobs");
        // Opened again, it starts blank.
        yield* page.click(button("Add URL"));
        yield* page.expect(address).toHaveValue("");
      }),
    ));

  test("a streaming site takes the sound only, or the video up to a height", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        const created = () =>
          server.runtime.runPromise(Jobs.use((jobs) => jobs.list)).then((list) => list[0]);
        const radio = (name: string) => role("radio", { name });

        yield* page.click(addUrl);
        // Auto, then a direct file, have nothing to choose.
        yield* page.expect(radio("Auto")).toBeChecked();
        yield* page.expect(radio("Video with sound")).toBeAbsent();
        yield* page.click(radio("Direct file"));
        yield* page.expect(radio("Video with sound")).toBeAbsent();
        yield* page.click(radio("Streaming site, such as YouTube"));
        yield* page.expect(radio("Video with sound")).toBeChecked();
        yield* page.expect(radio("Best")).toBeChecked();
        yield* page.click(radio("Sound only, for music"));
        // Quality is for video only.
        yield* page.expect(radio("Best")).toBeAbsent();
        yield* page.type(address, "https://www.youtube.com/watch?v=abc");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        expect(yield* Effect.promise(created)).toMatchObject({
          engine: "ytdlp",
          media: { kind: "audio", maxHeight: null },
        });

        // The choice is kept for the next add.
        yield* page.click(addUrl);
        yield* page.expect(radio("Sound only, for music")).toBeChecked();
        yield* page.click(radio("Video with sound"));
        yield* page.click(radio("720p"));
        yield* page.type(address, "https://www.youtube.com/watch?v=def");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        expect(yield* Effect.promise(created)).toMatchObject({
          engine: "ytdlp",
          media: { kind: "video", maxHeight: 720 },
        });
      }),
    ));

  test("Auto is the first choice, sent without choices for the server to look up", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.expect(role("radio", { name: "Auto" })).toBeChecked();
        yield* page.type(address, "https://example.com/watch?v=abc");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        const [job] = yield* Effect.promise(() =>
          server.runtime.runPromise(Jobs.use((jobs) => jobs.list)),
        );
        expect(job).toMatchObject({ engine: "auto", media: null });
      }),
    ));

  test("a direct file is sent without choices", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.click(role("radio", { name: "Direct file" }));
        yield* page.type(address, "https://example.com/files/big.iso");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        const [job] = yield* Effect.promise(() =>
          server.runtime.runPromise(Jobs.use((jobs) => jobs.list)),
        );
        expect(job).toMatchObject({ engine: "aria2", media: null });
      }),
    ));

  test("a refused address is explained inside the dialog", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(Locator.inside(Locator.className("top-bar"), button("Add URL")));
        yield* page.type(address, "http://127.0.0.1/secret.txt");
        yield* page.click(button("Add download"));
        yield* eventually(
          page
            .expect(Locator.inside(addDialog, role("status")))
            .toHaveText(
              "127.0.0.1 is a private or local address. Hoard only downloads from the public internet, unless the server's ALLOWED_HOSTS lists the host.",
            ),
        );
        yield* page.expect(addDialog).toExist();
      }),
    ));

  test("an address that is not http or https is caught before sending", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(Locator.inside(Locator.className("top-bar"), button("Add URL")));
        yield* page.type(address, "ftp://example.com/file");
        yield* page.click(button("Add download"));
        yield* page
          .expect(
            Locator.text("Start with https:// or http://, such as https://example.com/file.iso"),
          )
          .toExist();
        expect(server.requests).not.toContain("POST /api/jobs");
      }),
    ));

  test("n opens the dialog, but not while typing in a field", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.focus(search);
        yield* page.press("n", { editable: true });
        yield* page.expectIgnored();
        yield* page.expect(addDialog).toBeAbsent();
        yield* page.blur(search);
        yield* page.press("n");
        yield* page.expect(addDialog).toExist();
        yield* page.click(button("Cancel"));
        yield* page.expect(addDialog).toBeAbsent();
      }),
    ));

  test("from a view that wouldn't show it, moves to All", () =>
    playApp({ jobs: EVERY_STATE, url: "/?view=failed" }, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(Locator.inside(Locator.className("top-bar"), button("Add URL")));
        yield* page.type(address, "https://example.com/new.zip");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(row("new.zip")).toExist());
        const route = yield* currentRoute;
        expect(route._tag === "Downloads" && route.search.view).toBe("all");
        yield* page.expect(role("heading", { name: "All downloads", level: 1 })).toExist();
      }),
    ));
});

describe("Downloads: focus after the add dialog", () => {
  const fab = Locator.and(Locator.className("fab"), role("button", { name: "Add URL" }));

  test("Cancel, and the n key's dialog too, give focus back to Add URL", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(button("Add URL"));
        yield* page.click(button("Cancel"));
        yield* page.expect(addDialog).toBeAbsent();
        yield* page.expect(button("Add URL")).toBeFocused();
        yield* page.blur(button("Add URL"));
        yield* page.press("n");
        yield* page.expect(addDialog).toExist();
        yield* page.click(button("Cancel"));
        yield* page.expect(button("Add URL")).toBeFocused();
      }),
    ));

  test("on a phone, the floating button comes back with focus, after Cancel or an add", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(fab);
        yield* page.click(button("Cancel"));
        yield* page.expect(fab).toBeFocused();
        yield* page.click(fab);
        yield* page.type(address, "https://example.com/files/new.iso");
        yield* page.click(button("Add download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        yield* page.expect(fab).toBeFocused();
      }),
    ));
});
