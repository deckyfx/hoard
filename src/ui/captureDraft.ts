/** The capture rules as they are typed, for the dashboard's page and the extension's settings. Pure. */
import { Schema } from "effect";

import {
  type CaptureProblem,
  captureProblem,
  type CaptureRules,
  parseCaptureList,
} from "../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../domain/captureMatch.ts";

/** Every field as text: the lists' entries apart by blanks, commas or new lines. */
export const CaptureDraft = Schema.Struct({
  fileTypes: Schema.String,
  mimeTypes: Schema.String,
  minimumKB: Schema.String,
  neverSites: Schema.String,
  pageSites: Schema.String,
});

/** Decoded form of {@link CaptureDraft}. */
export type CaptureDraft = typeof CaptureDraft.Type;

/** The name of a field. */
export const CaptureField = Schema.Literals([
  "fileTypes",
  "mimeTypes",
  "minimumKB",
  "neverSites",
  "pageSites",
]);

/** Decoded form of {@link CaptureField}. */
export type CaptureField = typeof CaptureField.Type;

/** The rules as text: short types on a line, longer entries one to a line. */
export const captureDraftOf = (rules: CaptureRules): CaptureDraft => ({
  fileTypes: rules.fileTypes.join(" ").toUpperCase(),
  mimeTypes: rules.mimeTypes.join("\n"),
  minimumKB: String(rules.minimumKB),
  neverSites: rules.neverSites.join("\n"),
  pageSites: rules.pageSites.join("\n"),
});

/** The rules the text would be kept as. */
export const captureRulesOf = (draft: CaptureDraft): CaptureRules => ({
  fileTypes: parseCaptureList("fileTypes", draft.fileTypes),
  mimeTypes: parseCaptureList("mimeTypes", draft.mimeTypes),
  // Left empty it is no minimum.
  minimumKB: Number(draft.minimumKB.trim()),
  neverSites: parseCaptureList("neverSites", draft.neverSites),
  pageSites: parseCaptureList("pageSites", draft.pageSites),
});

/** What is wrong with the text, by the server's own rules; `null` when it can be saved. */
export const captureDraftProblem = (draft: CaptureDraft): CaptureProblem | null =>
  captureProblem(captureRulesOf(draft));

/** The text of the rules a new server starts with. */
export const DEFAULT_CAPTURE_DRAFT = captureDraftOf(DEFAULT_CAPTURE_RULES);
