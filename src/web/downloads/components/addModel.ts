/**
 * The add dialog's Schemas, rules and choices: what the steps draw with, in a
 * module of their own so the views do not import the dialog.
 */
import { Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";

import { Job, LIMITS, Media } from "../../../domain/Job.ts";
import { Resolved } from "../../../domain/Resolve.ts";
import { TAKE_FIELDS } from "../../../ui/takeModel.ts";
import { parseTags } from "../list.ts";

/** Rules of the add form. */
export const AddValidation = Validation.make(
  {
    url: {
      required: "Enter an address",
      rules: [
        [
          (url) => /^https?:\/\/\S+$/i.test(url.trim()) && URL.canParse(url.trim()),
          "Start with https:// or http://, such as https://example.com/file.iso",
        ],
      ],
    },
    fileName: {
      rules: [
        [
          (name) => name.trim().length <= LIMITS.fileNameLength,
          `At most ${LIMITS.fileNameLength} characters`,
        ],
      ],
    },
    tags: {
      rules: [
        [(text) => parseTags(text).length <= 32, "At most 32 tags"],
        [
          (text) => parseTags(text).every((tag) => tag.length <= LIMITS.tagLength),
          `Each tag at most ${LIMITS.tagLength} characters`,
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/** The fields of the add form. */
export const FieldName = Schema.Literals(["url", "fileName", "tags"]);

/** Step 1 asks for the address; step 2 shows what it is and what to take from it. */
export const AddStep = Schema.Literals(["address", "details"]);

/** Facts the add dialog reacts to. */
export const AddFormMessage = UiSchema.TaggedEnum({
  ChangedField: { name: FieldName, value: Schema.String },
  LeftField: { name: FieldName },
  ClosedDialog: {},
  /** Continue on step 1: the address is looked up. */
  SubmittedAddress: {},
  SucceededLookup: { url: Schema.String, resolved: Resolved },
  FailedLookup: { status: Schema.Finite, reason: Schema.String },
  ClickedBack: {},
  ChoseKind: { kind: Media.fields.kind },
  /** A height the page offers, or `null` for the best when it names none. */
  ChoseHeight: { height: Schema.NullOr(Schema.Finite) },
  ToggledSubtitle: { lang: Schema.String, auto: Schema.Boolean },
  /** The download button on step 2. */
  SubmittedForm: {},
  SucceededAddJob: { job: Job },
  FailedAddJob: { status: Schema.Finite, reason: Schema.String },
});

/** Decoded form of {@link AddFormMessage}. */
export type AddFormMessage = typeof AddFormMessage.Type;

/** What the dialog tells the page. */
export const AddFormEvents = UiSchema.TaggedEnum({
  /** Closed without adding; what was typed is kept for next time. */
  Closed: {},
  Added: { job: Job },
  LostSession: {},
});

/** What the dialog says after a try. */
export const AddNotice = UiSchema.TaggedEnum({
  Idle: {},
  Refused: { reason: Schema.String },
});

/** The dialog's Model. The lookup's answer is kept with the address it is for. */
export const AddModel = Schema.Struct({
  form: AddValidation.State,
  step: AddStep,
  looking: Schema.Boolean,
  /** What the lookup found, on step 2; `null` on step 1. */
  resolved: Schema.NullOr(Resolved),
  ...TAKE_FIELDS,
  adding: Schema.Boolean,
  notice: AddNotice,
});

/** Decoded form of {@link AddModel}. */
export type AddModel = typeof AddModel.Type;
