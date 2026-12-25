/**
 * What the extension takes over from the browser: the rules, kept by the
 * server and edited in the dashboard, that an extension copies with "Sync from
 * Hoard" and applies by itself. Shared by the server, the dashboard and the extension.
 */
import { Schema } from "effect";

/** Bounds of the rules. */
export const CAPTURE_LIMITS = {
  /** Entries of each list. */
  entries: 500,
  /** Characters of one entry. */
  entryLength: 253,
  /** 1 TiB, in KB: a larger one is a typo. */
  minimumKB: 1024 ** 3,
} as const;

const List = Schema.Array(
  Schema.String.check(Schema.isMaxLength(CAPTURE_LIMITS.entryLength)),
).check(Schema.isMaxLength(CAPTURE_LIMITS.entries));

/** Which downloads are caught, and where never. */
export const CaptureRules = Schema.Struct({
  /** File extensions, lower case without the dot; `?` stands for any one character. */
  fileTypes: List,
  /** MIME types, for files whose name does not say. */
  mimeTypes: List,
  /** Smaller files stay with the browser, in KB; one whose size is not known is caught. */
  minimumKB: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: CAPTURE_LIMITS.minimumKB })),
  /** Sites nothing is caught on, as {@link onSite} reads them. */
  neverSites: List,
  /** Sites whose pages are looked up for their videos and qualities. */
  pageSites: List,
});

/** Decoded form of {@link CaptureRules}. */
export type CaptureRules = typeof CaptureRules.Type;

/** The lists of {@link CaptureRules}. */
export type CaptureList = Exclude<keyof CaptureRules, "minimumKB">;

/** How each list's entries must read. */
const ENTRY: Readonly<Record<CaptureList, RegExp>> = {
  fileTypes: /^[a-z0-9?_+-]{1,16}$/,
  mimeTypes: /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/,
  neverSites: /^(?:\*\.)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/,
  pageSites: /^(?:\*\.)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/,
};

/** One entry as it is kept: lower case, a type without its dot, a site without the rest of its address. */
const tidyEntry = (list: CaptureList, entry: string): string => {
  const text = entry.trim().toLowerCase();
  if (list === "fileTypes") return text.replace(/^\*?\.+/, "");
  if (list === "mimeTypes") return text;
  return text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[:/?#].*$/, "");
};

const tidyList = (list: CaptureList, entries: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(entries.map((entry) => tidyEntry(list, entry)).filter((entry) => entry !== "")),
];

/** A list as typed, its entries apart by blanks, commas or new lines, as it would be kept. */
export const parseCaptureList = (list: CaptureList, text: string): ReadonlyArray<string> =>
  tidyList(list, text.split(/[\s,;]+/));

/** The rules as they are kept. */
export const tidyCaptureRules = (rules: CaptureRules): CaptureRules => ({
  fileTypes: tidyList("fileTypes", rules.fileTypes),
  mimeTypes: tidyList("mimeTypes", rules.mimeTypes),
  minimumKB: rules.minimumKB,
  neverSites: tidyList("neverSites", rules.neverSites),
  pageSites: tidyList("pageSites", rules.pageSites),
});

/** What is wrong with one field of the rules. */
export interface CaptureProblem {
  readonly field: keyof CaptureRules;
  readonly reason: string;
}

/** What a wrong entry should have been. */
const EXPECTED: Readonly<Record<CaptureList, string>> = {
  fileTypes: "a file extension, such as zip",
  mimeTypes: "a MIME type, such as application/zip",
  neverSites: "a site, such as example.com or *.example.com",
  pageSites: "a site, such as example.com or *.example.com",
};

/** What is wrong with tidied rules; `null` when they can be kept. */
export const captureProblem = (rules: CaptureRules): CaptureProblem | null => {
  for (const field of ["fileTypes", "mimeTypes", "neverSites", "pageSites"] as const) {
    const entries = rules[field];
    if (entries.length > CAPTURE_LIMITS.entries) {
      return { field, reason: `At most ${CAPTURE_LIMITS.entries} entries` };
    }
    const wrong = entries.find(
      (entry) => entry.length > CAPTURE_LIMITS.entryLength || !ENTRY[field].test(entry),
    );
    if (wrong !== undefined) {
      return { field, reason: `"${wrong.slice(0, 60)}" is not ${EXPECTED[field]}` };
    }
  }
  const { minimumKB } = rules;
  return Number.isInteger(minimumKB) && minimumKB >= 0 && minimumKB <= CAPTURE_LIMITS.minimumKB
    ? null
    : { field: "minimumKB", reason: "Enter a whole number of KB, 0 or more" };
};

/** The rules can't be kept. `reason` is safe to show. */
export class CaptureRulesRefused extends Schema.TaggedError<CaptureRulesRefused>()(
  "CaptureRulesRefused",
  { reason: Schema.String },
) {}
