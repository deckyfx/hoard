/**
 * The add dialog's Schemas, rules and choices: what the steps draw with, in a
 * module of their own so the views do not import the dialog.
 */
import { Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Job, LIMITS, Media, MEDIA_LIMITS, SubtitleChoice } from "../../../domain/Job.ts";
import { Resolved, type ResolvedQuality } from "../../../domain/Resolve.ts";
import { isMusicSite } from "../../../ui/media.ts";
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
  /** More options was opened or closed. */
  ToggledMore: { open: Schema.Boolean },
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
  /** `null` until chosen: Audio only on YouTube Music, else the video. */
  kind: Schema.NullOr(Media.fields.kind),
  /** `null` until chosen: see {@link defaultHeight}. */
  height: Schema.NullOr(Schema.Finite),
  subtitles: Schema.Array(SubtitleChoice),
  /** Whether More options is open; it opens by itself when tags are kept from before. */
  moreOpen: Schema.Boolean,
  adding: Schema.Boolean,
  notice: AddNotice,
});

/** Decoded form of {@link AddModel}. */
export type AddModel = typeof AddModel.Type;

/** The dialog's view builder, typed by its messages. */
export type H = Html.H<AddFormMessage>;

/** Heights above this may only come as VP9 or AV1, saved as MKV. */
export const MP4_UP_TO = 1080;

/**
 * The height chosen unless the user picks one: the tallest at or below
 * {@link MP4_UP_TO} (MP4 first), else the tallest there is; `null` when the
 * page names none, which takes the best.
 */
export const defaultHeight = (resolved: Resolved): number | null =>
  resolved.heights.find((height) => height <= MP4_UP_TO) ?? resolved.heights[0] ?? null;

/** Video or Audio only, as chosen or as the page suggests. */
export const kindOf = (model: AddModel, resolved: Resolved, url: string): Media["kind"] =>
  resolved.hasAudio && (model.kind ?? (isMusicSite(url) ? "audio" : "video")) === "audio"
    ? "audio"
    : "video";

/** The height chosen, if the page still offers it, else {@link defaultHeight}. */
export const heightOf = (model: AddModel, resolved: Resolved): number | null =>
  model.height !== null && resolved.heights.includes(model.height)
    ? model.height
    : defaultHeight(resolved);

/** What the download takes, with the choices the page does not offer dropped. */
export const mediaOf = (model: AddModel, resolved: Resolved, url: string): Media => {
  const kind = kindOf(model, resolved, url);
  if (kind === "audio") return { kind, maxHeight: null };
  const offered = new Set(resolved.subtitles.map(({ lang, auto }) => `${auto}:${lang}`));
  const subtitles = model.subtitles
    .filter(({ lang, auto }) => offered.has(`${auto}:${lang}`))
    .slice(0, MEDIA_LIMITS.subtitles);
  return {
    kind,
    maxHeight: heightOf(model, resolved),
    ...(subtitles.length === 0 ? {} : { subtitles }),
  };
};

/** The quality the page offers at `height`; `undefined` when it names none there. */
export const qualityAt = (resolved: Resolved, height: number | null): ResolvedQuality | undefined =>
  resolved.qualities.find((quality) => quality.height === height);

/**
 * The container a video would be saved in: with subtitles at or below
 * {@link MP4_UP_TO} it is remuxed to MP4; else what the formats it takes
 * allow; `null` when unknown.
 */
export const containerOf = (media: Media, resolved: Resolved): "mp4" | "mkv" | null => {
  if (
    (media.subtitles?.length ?? 0) > 0 &&
    media.maxHeight !== null &&
    media.maxHeight <= MP4_UP_TO
  ) {
    return "mp4";
  }
  return qualityAt(resolved, media.maxHeight)?.container ?? null;
};

/** The extension of what is saved, without the dot, or `null` when unknown. */
export const savedExtension = (media: Media, resolved: Resolved): string | null =>
  media.kind === "audio" ? (resolved.audio?.ext ?? null) : containerOf(media, resolved);

/**
 * What the download button says it does: `Download 1080p MP4`, `Download M4A`,
 * or plainer words when the page does not say.
 */
export const downloadLabel = (media: Media, resolved: Resolved): string => {
  const ext = savedExtension(media, resolved)?.toUpperCase();
  if (media.kind === "audio") return ext === undefined ? "Download audio" : `Download ${ext}`;
  const height = media.maxHeight === null ? null : `${media.maxHeight}p`;
  if (height === null) return ext === undefined ? "Download video" : `Download ${ext} video`;
  return ext === undefined ? `Download ${height}` : `Download ${height} ${ext}`;
};

/** A file name without its extension: the extension follows what yt-dlp saves. */
export const stemOf = (name: string): string => name.replace(/\.[A-Za-z0-9]{1,8}$/, "") || name;
