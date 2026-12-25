import { describe, expect, test } from "bun:test";
import { Effect, type Scope } from "effect";
import { Story } from "effect/ui/testing";

import { BUILT_IN_CATEGORIES } from "../../../domain/Category.ts";
import { TEST_FILE, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { AddFormMessage, AddJob, AddFormNoDeps, AddValidation, LookUpAddress } from "./AddForm.ts";

const PROPS = { open: true, categories: BUILT_IN_CATEGORIES };

const story = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

describe("Add dialog: the steps", () => {
  test("Continue looks the address up; the answer's name fills the form, the address is kept", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, PROPS);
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
        s.send(AddFormMessage.SubmittedForm())
          .expectExact(
            AddJob.make({
              url: "https://files.example/a.bin",
              fileName: "file.bin",
              category: "programs",
              engine: "aria2",
              media: null,
            }),
          )
          .resolve(AddJob, AddFormMessage.FailedAddJob({ status: 500, reason: "Down" }));
        // Back keeps the address.
        s.send(AddFormMessage.ClickedBack()).send(AddFormMessage.SubmittedAddress());
        expect(s.model.step).toBe("address");
        s.resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({
            url: "https://files.example/a.bin",
            resolved: TEST_FILE,
          }),
        );
        expect(AddValidation.validate(s.model.form).fields.url.value).toBe(
          "https://files.example/a.bin",
        );
      }),
    ));

  test("a video takes its chosen height and subtitles; a refused lookup stays on step 1", () =>
    story(
      Effect.gen(function* () {
        const url = "https://video.example/watch?v=1";
        const s = yield* Story.make(AddFormNoDeps, PROPS);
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
              category: "video",
              engine: "ytdlp",
              media: { kind: "video", maxHeight: 2160, subtitles: [{ lang: "en", auto: false }] },
            }),
          )
          .resolve(AddJob, AddFormMessage.FailedAddJob({ status: 500, reason: "Down" }));
      }),
    ));

  test("the category follows the name until one is chosen; a new lookup starts afresh", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, PROPS);
        const url = "https://files.example/a.bin";
        const found = AddFormMessage.SucceededLookup({ url, resolved: TEST_FILE });
        const job = { url, fileName: "a.iso", engine: "aria2", media: null } as const;
        const failed = AddFormMessage.FailedAddJob({ status: 500, reason: "Down" });
        s.send(AddFormMessage.ChangedField({ name: "url", value: url }))
          .send(AddFormMessage.SubmittedAddress())
          .resolve(LookUpAddress, found)
          .send(AddFormMessage.ChangedField({ name: "fileName", value: "a.iso" }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(AddJob.make({ ...job, category: "compressed" }))
          .resolve(AddJob, failed)
          .send(AddFormMessage.ChoseCategory({ category: "video" }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(AddJob.make({ ...job, category: "video" }))
          .resolve(AddJob, failed)
          .send(AddFormMessage.ClickedBack())
          .send(AddFormMessage.SubmittedAddress())
          .resolve(LookUpAddress, found);
        expect(s.model.category).toBeNull();
      }),
    ));
});
