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
  const radio = (name: string | RegExp) => role("radio", { name });
  const created = (server: {
    runtime: { runPromise: <A>(e: Effect.Effect<A, never, Jobs>) => Promise<A> };
  }) => server.runtime.runPromise(Jobs.use((jobs) => jobs.list)).then((list) => list[0]);

  test("Add URL asks for the address, looks it up, then adds the file and lights up its row", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(button("Add URL"));
        yield* page.expect(role("dialog", { name: "Add a download" })).toExist();
        // Step 1 is the address alone.
        yield* page.expect(fileName).toBeAbsent();
        yield* page.type(address, "https://example.com/files/big.iso");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(role("dialog", { name: "Download file" })).toExist());
        expect(server.requests).toContain("POST /api/jobs/resolve");
        // What the probe found about the file.
        yield* page.expect(Locator.text("Resumable")).toExist();
        yield* page.expect(Locator.text("application/octet-stream")).toExist();
        yield* page.expect(Locator.text("files.example")).toExist();
        yield* page.expect(Locator.attr("data-size")).toHaveText("5.0 MB");
        yield* page.expect(fileName).toHaveValue("file.bin");
        yield* page.type(fileName, "renamed.iso");
        // A tag is suggested from the site, and a click types it.
        yield* page.click(button("example"));
        yield* page.expect(tags).toHaveValue("example");
        yield* page.expect(button("example")).toHaveAttribute("aria-pressed", "true");
        yield* page.click(button("Start download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        yield* eventually(page.expect(row("renamed.iso")).toExist());
        yield* page.expect(row("renamed.iso")).toHaveAttribute("data-new", "");
        yield* page.expect(inRow("renamed.iso", Locator.text("from dashboard"))).toExist();
        yield* page.expect(Locator.text("Added renamed.iso.")).toExist();
        expect(yield* Effect.promise(() => created(server))).toMatchObject({
          engine: "aria2",
          media: null,
        });
        // Opened again, it starts blank, at step 1.
        yield* page.click(button("Add URL"));
        yield* page.expect(address).toHaveValue("");
        yield* page.expect(button("Continue")).toExist();
      }),
    ));

  test("a video page offers what it has, with sizes, and the button says what it saves", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "https://www.youtube.com/watch?v=abc");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(role("dialog", { name: "Download video" })).toExist());
        yield* page.expect(Locator.attr("data-title")).toHaveText("A concert");
        yield* page.expect(Locator.attr("data-uploader")).toHaveText("The Band · www.youtube.com");
        yield* page
          .expect(Locator.attr("data-address"))
          .toHaveText("https://www.youtube.com/watch?v=abc");
        // The tallest MP4 height is chosen first; every offered height has its size.
        yield* page.expect(radio(/^1080p/)).toBeChecked();
        yield* page.expect(radio("2160p MKV · ~1.8 GB")).toExist();
        yield* page.expect(radio("480p MP4 · size unknown")).toExist();
        yield* page
          .expect(Locator.text("1440p and above may be saved as MKV.", { exact: false }))
          .toExist();
        yield* page.expect(button("Download 1080p MP4")).toExist();
        yield* page.expect(fileName).toHaveValue("A concert");
        yield* page.expect(Locator.attr("data-extension")).toHaveText(".mp4");
        yield* page.click(radio(/^2160p/));
        yield* page.expect(button("Download 2160p MKV")).toExist();
        yield* page.click(role("checkbox", { name: "German (auto-generated)" }));
        yield* page.click(radio(/^720p/));
        yield* page.click(button("Download 720p MP4"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        expect(yield* Effect.promise(() => created(server))).toMatchObject({
          engine: "ytdlp",
          fileName: "A concert",
          media: { kind: "video", maxHeight: 720, subtitles: [{ lang: "de", auto: true }] },
        });

        // Audio only: no quality, the sound's own format.
        yield* page.click(addUrl);
        yield* page.type(address, "https://www.youtube.com/watch?v=def");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(radio("Audio only")).toExist());
        yield* page.click(radio("Audio only"));
        yield* page.expect(radio(/^1080p/)).toBeAbsent();
        yield* page
          .expect(Locator.attr("data-audio"))
          .toHaveText("Saves the sound as it is served, with its cover and tags: M4A · ~4.0 MB");
        yield* page.click(button("Download M4A"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        expect(yield* Effect.promise(() => created(server))).toMatchObject({
          engine: "ytdlp",
          media: { kind: "audio", maxHeight: null },
        });
      }),
    ));

  test("YouTube Music starts on Audio only", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "https://music.youtube.com/watch?v=abc");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(radio("Audio only")).toBeChecked());
        yield* page.expect(button("Download M4A")).toExist();
      }),
    ));

  test("Back returns to the address as typed; an address yt-dlp does not know is a file", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "https://www.youtube.com/watch?v=abc");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(button("Back")).toExist());
        yield* page.click(button("Back"));
        yield* page.expect(address).toHaveValue("https://www.youtube.com/watch?v=abc");
        yield* page.type(address, "https://example.com/unknown/page");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(role("dialog", { name: "Download file" })).toExist());
        yield* page.click(button("Start download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        expect(yield* Effect.promise(() => created(server))).toMatchObject({ engine: "aria2" });
      }),
    ));

  test("Cancel on step 2 closes without a new lookup; the next opening is step 1 with the address", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "https://www.youtube.com/watch?v=abc");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(button("Download 1080p MP4")).toExist());
        const lookups = () =>
          server.requests.filter((line) => line === "POST /api/jobs/resolve").length;
        expect(lookups()).toBe(1);
        yield* page.click(button("Cancel"));
        yield* page.expect(addDialog).toBeAbsent();
        yield* page.click(addUrl);
        yield* page.expect(address).toHaveValue("https://www.youtube.com/watch?v=abc");
        yield* page.expect(button("Continue")).toExist();
        expect(lookups()).toBe(1);
      }),
    ));

  test("a refused lookup says why on step 1 and keeps the address", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "https://example.com/broken/page");
        yield* page.click(button("Continue"));
        yield* eventually(
          page
            .expect(Locator.inside(addDialog, role("status")))
            .toHaveText("HTTP Error 403: Forbidden."),
        );
        yield* page.expect(role("dialog", { name: "Add a download" })).toExist();
        yield* page.expect(address).toHaveValue("https://example.com/broken/page");
        expect(server.requests).not.toContain("POST /api/jobs");
      }),
    ));

  test("a refused address is explained inside the dialog", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "http://127.0.0.1/secret.txt");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(button("Start download")).toExist());
        yield* page.click(button("Start download"));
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
        yield* page.click(addUrl);
        yield* page.type(address, "ftp://example.com/file");
        yield* page.click(button("Continue"));
        yield* page
          .expect(
            Locator.text("Start with https:// or http://, such as https://example.com/file.iso"),
          )
          .toExist();
        expect(server.requests).not.toContain("POST /api/jobs/resolve");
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

  test("leaving the empty address is no error, and one from Continue is gone at the next opening", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        const error = Locator.text("Enter an address");
        yield* page.click(addUrl);
        yield* page.focus(address);
        yield* page.blur(address);
        yield* page.expect(error).toBeAbsent();
        yield* page.click(button("Continue"));
        yield* page.expect(error).toExist();
        yield* page.click(button("Cancel"));
        yield* page.click(addUrl);
        yield* page.expect(addDialog).toExist();
        yield* page.expect(error).toBeAbsent();
      }),
    ));

  test("from a view that wouldn't show it, moves to All", () =>
    playApp({ jobs: EVERY_STATE, url: "/?view=failed" }, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(addUrl);
        yield* page.type(address, "https://example.com/new.zip");
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(fileName).toExist());
        yield* page.type(fileName, "new.zip");
        yield* page.click(button("Start download"));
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
        yield* page.click(button("Continue"));
        yield* eventually(page.expect(button("Start download")).toExist());
        yield* page.click(button("Start download"));
        yield* eventually(page.expect(addDialog).toBeAbsent());
        yield* page.expect(fab).toBeFocused();
      }),
    ));
});
