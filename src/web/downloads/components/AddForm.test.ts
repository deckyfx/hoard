import { describe, expect, test } from "bun:test";
import { Effect, type Scope } from "effect";
import { Story } from "effect/ui/testing";

import { TEST_FILE, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { AddFormMessage, AddJob, AddFormNoDeps, AddValidation, LookUpAddress } from "./AddForm.ts";

const story = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

describe("Add dialog: the steps", () => {
  test("Continue looks the address up; the answer's name fills the form, tags typed are kept", () =>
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
        s.send(AddFormMessage.ChangedField({ name: "tags", value: "linux, iso" }))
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
        // Back keeps the address and the tags.
        s.send(AddFormMessage.ClickedBack()).send(AddFormMessage.SubmittedAddress());
        expect(s.model.step).toBe("address");
        s.resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({
            url: "https://files.example/a.bin",
            resolved: TEST_FILE,
          }),
        );
        expect(AddValidation.validate(s.model.form).fields.tags.value).toBe("linux, iso");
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

  test("a kept tag that breaks a rule does not hold up Continue, which does not show tags", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, { open: true });
        s.send(AddFormMessage.ChangedField({ name: "url", value: "https://files.example/a.bin" }))
          .send(AddFormMessage.ChangedField({ name: "tags", value: "x".repeat(500) }))
          .send(AddFormMessage.SubmittedAddress())
          .expectExact(LookUpAddress.make({ url: "https://files.example/a.bin" }))
          .resolve(LookUpAddress, AddFormMessage.FailedLookup({ status: 422, reason: "No." }));
      }),
    ));
});
