/**
 * Looking an address up before it is downloaded: `POST /api/jobs/resolve` asks
 * yt-dlp what the address is, and answers with what a client needs to offer
 * the choices. Never yt-dlp's own output: only these fields, each bounded.
 */
import { Schema } from "effect";

import { Cookie, Engine } from "./Job.ts";

/** Bounds of a lookup and of its answer. */
export const LOOKUP_LIMITS = {
  /** How long yt-dlp may take before it is stopped. */
  timeoutSeconds: 45,
  /** Lookups running at once, for all callers together; one more is refused as busy. */
  concurrent: 2,
  /** yt-dlp's answer, in bytes; a larger one is refused. */
  outputBytes: 16 * 1024 * 1024,
  titleLength: 300,
  thumbnailLength: 2048,
  heights: 20,
  subtitles: 100,
  subtitleNameLength: 100,
} as const;

/** A subtitle track a page has. */
export const ResolvedSubtitle = Schema.Struct({
  /** As yt-dlp names it, matching `SUBTITLE_LANG`. */
  lang: Schema.String,
  /** The language's name, to show. */
  name: Schema.String,
  /** The site's automatic captions rather than ones it was given. */
  auto: Schema.Boolean,
});

/** Decoded form of {@link ResolvedSubtitle}. */
export type ResolvedSubtitle = typeof ResolvedSubtitle.Type;

/** What a lookup found. */
export const Resolved = Schema.Struct({
  /**
   * `aria2` when the address is a file itself (yt-dlp's generic extractor
   * found a direct link and nothing else), `ytdlp` for a page with media.
   */
  engine: Engine,
  /** The page's title; empty when it has none. */
  title: Schema.String,
  /** Whole seconds; `null` when unknown. */
  durationSeconds: Schema.NullOr(Schema.Finite),
  /** An http(s) address of a picture of it; `null` when there is none. */
  thumbnail: Schema.NullOr(Schema.String),
  /** The video heights it comes in, tallest first; empty when the site does not say. */
  heights: Schema.Array(Schema.Finite),
  /** Whether it has sound, so "Sound only" makes sense. */
  hasAudio: Schema.Boolean,
  /** Given ones first, then automatic ones. */
  subtitles: Schema.Array(ResolvedSubtitle),
  /** A file name for it, with the extension it would be saved with; empty when there is none. */
  suggestedName: Schema.String,
});

/** Decoded form of {@link Resolved}. */
export type Resolved = typeof Resolved.Type;

/** What a client sends to look an address up: the fields of `CreateJob` that reach the site. */
export const ResolveRequest = Schema.Struct({
  url: Schema.String,
  referer: Schema.optionalKey(Schema.String),
  userAgent: Schema.optionalKey(Schema.String),
  cookies: Schema.Array(Cookie),
});

/** Decoded form of {@link ResolveRequest}. */
export type ResolveRequest = typeof ResolveRequest.Type;

/**
 * Why a lookup gave no answer:
 * - `unsupported`: yt-dlp knows no media at the address
 * - `playlist`: the address is a playlist, which is not downloaded this phase
 * - `unavailable`: yt-dlp could not be started
 * - `failed`: anything else, such as a timeout or the site's refusal
 */
export const LookupFailure = Schema.Literals(["unsupported", "playlist", "unavailable", "failed"]);

/** Decoded form of {@link LookupFailure}. */
export type LookupFailure = typeof LookupFailure.Type;

/** The address could not be looked up. `reason` is safe to show. */
export class LookupFailed extends Schema.TaggedError<LookupFailed>()("LookupFailed", {
  kind: LookupFailure,
  reason: Schema.String,
}) {}

/** {@link LOOKUP_LIMITS} lookups are running already. */
export class LookupBusy extends Schema.TaggedError<LookupBusy>()("LookupBusy", {
  limit: Schema.Finite,
}) {}
