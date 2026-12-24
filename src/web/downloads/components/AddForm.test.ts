import { describe, expect, test } from "bun:test";
import { Effect, type Scope } from "effect";
import { Story } from "effect/ui/testing";

import { TEST_FILE, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { AddFormMessage, AddJob, AddFormNoDeps, LookUpAddress } from "./AddForm.ts";
import { defaultHeight, downloadLabel, stemOf } from "./addModel.ts";

const story = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

describe("Add dialog: the steps", () => {
  test("Continue looks the address up; the answer's name fills the form, tags under More options", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, { open: true });
        s.send(AddFormMessage.ChangedField({ name: "url", value: " https://files.example/a.bin " }))
          .send(AddFormMessage.SubmittedAddress())
          .expectExact(LookUpAddress.make({ url: "https://files.example/a.bin" }));
        expect(s.model.looking).toBe(true);
        s.resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({
            url: "https://files.example/a.bin",
            resolved: TEST_FILE,
          }),
        );
        expect(s.model.step).toBe("details");
        expect(s.model.moreOpen).toBe(false);
        s.send(AddFormMessage.ToggledMore({ open: true }))
          .send(AddFormMessage.ChangedField({ name: "tags", value: "linux, iso" }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(
            AddJob.make({
              url: "https://files.example/a.bin",
              fileName: "file.bin",
              tags: ["linux", "iso"],
              engine: "aria2",
              media: null,
            }),
          )
          .resolve(AddJob, AddFormMessage.FailedAddJob({ status: 500, reason: "Down" }));
        // Back keeps the address and the tags; the next answer opens More options to show them.
        s.send(AddFormMessage.ClickedBack()).send(AddFormMessage.SubmittedAddress());
        expect(s.model.step).toBe("address");
        s.resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({
            url: "https://files.example/a.bin",
            resolved: TEST_FILE,
          }),
        );
        expect(s.model.moreOpen).toBe(true);
      }),
    ));

  test("a video takes its chosen height and subtitles; a refused lookup stays on step 1", () =>
    story(
      Effect.gen(function* () {
        const url = "https://video.example/watch?v=1";
        const s = yield* Story.make(AddFormNoDeps, { open: true });
        s.send(AddFormMessage.ChangedField({ name: "url", value: url }))
          .send(AddFormMessage.SubmittedAddress())
          .resolve(LookUpAddress, AddFormMessage.FailedLookup({ status: 422, reason: "No." }));
        expect(s.model.step).toBe("address");
        expect(s.model.notice).toEqual({ _tag: "Refused", reason: "No." });
        s.send(AddFormMessage.SubmittedAddress()).resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({ url, resolved: TEST_PAGE }),
        );
        s.send(AddFormMessage.ChoseHeight({ height: 2160 }))
          .send(AddFormMessage.ToggledSubtitle({ lang: "en", auto: false }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(
            AddJob.make({
              url,
              fileName: "A concert",
              tags: [],
              engine: "ytdlp",
              media: { kind: "video", maxHeight: 2160, subtitles: [{ lang: "en", auto: false }] },
            }),
          )
          .resolve(AddJob, AddFormMessage.FailedAddJob({ status: 500, reason: "Down" }));
      }),
    ));
});

describe("Add dialog: what it offers", () => {
  test("the tallest MP4 height first, else the tallest, else the best", () => {
    expect(defaultHeight(TEST_PAGE)).toBe(1080);
    expect(defaultHeight({ ...TEST_PAGE, heights: [2160, 1440] })).toBe(2160);
    expect(defaultHeight({ ...TEST_PAGE, heights: [] })).toBeNull();
  });

  test("the button says what is saved, in plainer words when the page does not say", () => {
    expect(downloadLabel({ kind: "video", maxHeight: 1080 }, TEST_PAGE)).toBe("Download 1080p MP4");
    // Subtitles at 1080p or below are remuxed to MP4, whatever the formats.
    expect(
      downloadLabel(
        { kind: "video", maxHeight: 720, subtitles: [{ lang: "en", auto: false }] },
        { ...TEST_PAGE, qualities: [] },
      ),
    ).toBe("Download 720p MP4");
    expect(downloadLabel({ kind: "video", maxHeight: 2160 }, TEST_PAGE)).toBe("Download 2160p MKV");
    expect(downloadLabel({ kind: "video", maxHeight: null }, { ...TEST_PAGE, qualities: [] })).toBe(
      "Download video",
    );
    expect(downloadLabel({ kind: "audio", maxHeight: null }, TEST_PAGE)).toBe("Download M4A");
    expect(downloadLabel({ kind: "audio", maxHeight: null }, { ...TEST_PAGE, audio: null })).toBe(
      "Download audio",
    );
    expect(stemOf("A concert.webm")).toBe("A concert");
    expect(stemOf(".hidden")).toBe(".hidden");
  });
});
