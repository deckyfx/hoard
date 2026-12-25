/**
 * What to take from a looked-up page: the choices, their defaults and what
 * they save. Shared by the dashboard's Add URL and the extension's window, so
 * the same page offers and saves the same thing in both.
 */
import { Schema } from "effect";

import { type Category, detectCategory, OTHER } from "../domain/Category.ts";
import { Media, MEDIA_LIMITS, SubtitleChoice } from "../domain/Job.ts";
import { withoutMediaExtension } from "../domain/mediaName.ts";
import type { Resolved, ResolvedQuality } from "../domain/Resolve.ts";
import { isMusicSite } from "./media.ts";

/** The choices, as fields of a component's Model. */
export const TAKE_FIELDS = {
  /** `null` until chosen: Audio only on YouTube Music, else the video. */
  kind: Schema.NullOr(Media.fields.kind),
  /** `null` until chosen: see {@link defaultHeight}. */
  height: Schema.NullOr(Schema.Finite),
  subtitles: Schema.Array(SubtitleChoice),
  /** A category's id; `null` until chosen: see {@link categoryOf}. */
  category: Schema.NullOr(Schema.String),
} as const;

/** The choices made so far. */
export type TakeChoices = Schema.Struct<typeof TAKE_FIELDS>["Type"];

/** Nothing chosen yet: the page's own suggestion. */
export const NO_CHOICES: TakeChoices = {
  kind: null,
  height: null,
  subtitles: [],
  category: null,
};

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
const kindOf = (choices: TakeChoices, resolved: Resolved, url: string): Media["kind"] =>
  resolved.hasAudio && (choices.kind ?? (isMusicSite(url) ? "audio" : "video")) === "audio"
    ? "audio"
    : "video";

/** What the download takes, with the choices the page does not offer dropped. */
export const mediaOf = (choices: TakeChoices, resolved: Resolved, url: string): Media => {
  const kind = kindOf(choices, resolved, url);
  if (kind === "audio") return { kind, maxHeight: null };
  const offered = new Set(resolved.subtitles.map(({ lang, auto }) => `${auto}:${lang}`));
  const subtitles = choices.subtitles
    .filter(({ lang, auto }) => offered.has(`${auto}:${lang}`))
    .slice(0, MEDIA_LIMITS.subtitles);
  const maxHeight =
    choices.height !== null && resolved.heights.includes(choices.height)
      ? choices.height
      : defaultHeight(resolved);
  return { kind, maxHeight, ...(subtitles.length === 0 ? {} : { subtitles }) };
};

/** Adds a subtitle, or takes it away; at the limit, only the latter. */
export const toggleSubtitle = (
  chosen: ReadonlyArray<SubtitleChoice>,
  { lang, auto }: SubtitleChoice,
): ReadonlyArray<SubtitleChoice> => {
  const others = chosen.filter((one) => one.lang !== lang || one.auto !== auto);
  if (others.length < chosen.length) return others;
  return chosen.length >= MEDIA_LIMITS.subtitles ? chosen : [...chosen, { lang, auto }];
};

/** The quality the page offers at `height`; `undefined` when it names none there. */
const qualityAt = (resolved: Resolved, height: number | null): ResolvedQuality | undefined =>
  resolved.qualities.find((quality) => quality.height === height);

/**
 * The container a video would be saved in. With subtitles yt-dlp picks MKV,
 * which the engine remuxes to MP4 at or below {@link MP4_UP_TO}; without, it
 * is what the formats allow; `null` when unknown.
 */
export const containerOf = (media: Media, resolved: Resolved): ResolvedQuality["container"] => {
  if ((media.subtitles?.length ?? 0) > 0) {
    return media.maxHeight !== null && media.maxHeight <= MP4_UP_TO ? "mp4" : "mkv";
  }
  return qualityAt(resolved, media.maxHeight)?.container ?? null;
};

/** The extension of what is saved, without the dot, or `null` when unknown. */
export const savedExtension = (media: Media, resolved: Resolved): string | null =>
  media.kind === "audio" ? (resolved.audio?.ext ?? null) : containerOf(media, resolved);

/**
 * What the download button says it does: `Start download` for a file, else
 * `Download 1080p MP4`, `Download M4A`, or plainer words when the page does
 * not say.
 */
export const downloadLabel = (media: Media, resolved: Resolved): string => {
  if (resolved.engine === "aria2") return "Start download";
  const ext = savedExtension(media, resolved)?.toUpperCase();
  if (media.kind === "audio") return ext === undefined ? "Download audio" : `Download ${ext}`;
  const height = media.maxHeight === null ? null : `${media.maxHeight}p`;
  if (height === null) return ext === undefined ? "Download video" : `Download ${ext} video`;
  return ext === undefined ? `Download ${height}` : `Download ${height} ${ext}`;
};

/** The name to start with: a file's whole, a page's without the extension, which follows the choices. */
export const suggestedNameOf = (resolved: Resolved): string =>
  resolved.engine === "aria2"
    ? resolved.suggestedName
    : withoutMediaExtension(resolved.suggestedName);

/** What a category is told from while the download is being chosen. */
export interface CategoryClues {
  readonly resolved: Resolved;
  /** What would be taken now; only read for a page. */
  readonly media: Media;
  /** The name as typed. */
  readonly fileName: string;
}

/** The category these clues say: a page's from what is saved, a file's from its name, then its content type. */
const suggestedCategory = (
  categories: ReadonlyArray<Category>,
  { resolved, media, fileName }: CategoryClues,
): string => {
  if (resolved.engine === "aria2") {
    return detectCategory(categories, {
      fileName: fileName.trim() || resolved.suggestedName,
      contentType: resolved.file?.contentType ?? null,
    });
  }
  // A page's name is typed without its extension, so only what is saved says it.
  const extension = savedExtension(media, resolved);
  return detectCategory(categories, {
    fileName: extension === null ? null : `file.${extension}`,
    media,
  });
};

/** The category the form shows: the one chosen, while it is there, else the suggestion. */
export const categoryOf = (
  choices: Pick<TakeChoices, "category">,
  categories: ReadonlyArray<Category>,
  clues: CategoryClues,
): string =>
  choices.category !== null && categories.some(({ id }) => id === choices.category)
    ? choices.category
    : suggestedCategory(categories, clues);

/**
 * The category to send, or `null` to leave it to the server. A suggestion is
 * sent as it is shown, but for {@link OTHER}: that only says nothing is known
 * yet, and the server may still learn the file's real name.
 */
export const sentCategory = (
  choices: Pick<TakeChoices, "category">,
  /** `null` when they could not be read: the form shows none then. */
  categories: ReadonlyArray<Category> | null,
  clues: CategoryClues,
): string | null => {
  if (categories === null) return null;
  const category = categoryOf(choices, categories, clues);
  return category === OTHER && choices.category !== OTHER ? null : category;
};
