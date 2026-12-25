/**
 * Categories: what kind of thing a download is, told from its file's
 * extension, and the folder its file goes to. Shared by the server, which
 * keeps them and sorts by them, and the pages, which show and suggest them.
 */
import { Schema } from "effect";

import type { Media } from "./Job.ts";

/** The pictures a category can have; the pages draw each in its own colour. */
export const CATEGORY_ICONS = [
  "video",
  "music",
  "image",
  "document",
  "archive",
  "program",
  "package",
  "disc",
  "book",
  "game",
  "code",
  "font",
  "folder",
  "star",
  "file",
] as const;

/** A category's picture. */
export const CategoryIcon = Schema.Literals(CATEGORY_ICONS);

/** Decoded form of {@link CategoryIcon}. */
export type CategoryIcon = typeof CategoryIcon.Type;

/** Bounds of what a category holds. */
export const CATEGORY_LIMITS = {
  /** All categories together, the built-in ones included. */
  count: 50,
  nameLength: 40,
  /** Extensions of one category. */
  extensions: 100,
  extensionLength: 16,
  /** UTF-8 bytes, as file systems count a folder's name. */
  folderBytes: 200,
} as const;

/** A category as clients see it. */
export const Category = Schema.Struct({
  /** Fixed for a built-in one, such as `video`; made by the server for any other. */
  id: Schema.String,
  name: Schema.String,
  icon: CategoryIcon,
  /** Lower case, without the dot. One extension belongs to one category. */
  extensions: Schema.Array(Schema.String),
  /** The folder its files go to, one name inside the download folder; empty for that folder itself. */
  folder: Schema.String,
  /** Comes with Hoard: it can be changed, not deleted. */
  builtIn: Schema.Boolean,
});

/** Decoded form of {@link Category}. */
export type Category = typeof Category.Type;

/** What a person fills in for a category. */
export type CategoryFields = Pick<Category, "name" | "icon" | "extensions" | "folder">;

/** The category of whatever no other one takes. It has no extensions of its own. */
export const OTHER = "other";

/** The categories a new server starts with, in the order they are listed. */
export const BUILT_IN_CATEGORIES: ReadonlyArray<Category> = (
  [
    [
      "video",
      "Video",
      "video",
      ["mkv", "mp4", "m4v", "mov", "avi", "webm", "wmv", "flv", "mpg", "mpeg", "ts", "3gp", "ogv"],
    ],
    [
      "music",
      "Music",
      "music",
      ["mp3", "flac", "wav", "ogg", "oga", "opus", "m4a", "aac", "wma", "aiff", "mka"],
    ],
    [
      "images",
      "Images",
      "image",
      ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "tif", "tiff", "heic", "psd"],
    ],
    [
      "documents",
      "Documents",
      "document",
      [
        ...["pdf", "txt", "md", "doc", "docx", "odt", "rtf", "epub", "mobi", "xls", "xlsx", "ods"],
        ...["csv", "ppt", "pptx", "odp"],
      ],
    ],
    [
      "compressed",
      "Compressed",
      "archive",
      [
        ...["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "lz", "lzma", "cab"],
        ...["iso", "img", "dmg", "vhd", "vhdx", "qcow2", "vmdk"],
      ],
    ],
    [
      "programs",
      "Programs",
      "program",
      [
        ...["exe", "msi", "app", "bat", "sh", "run", "bin", "appimage"],
        ...["deb", "rpm", "apk", "pkg", "snap", "flatpak", "jar", "whl", "crx", "xpi"],
      ],
    ],
    [OTHER, "Other", "file", []],
  ] as const
).map(([id, name, icon, extensions]) => ({
  id,
  name,
  icon,
  extensions,
  folder: name,
  builtIn: true,
}));

/** The extension of a file name, lower case and without the dot; `null` when it has none. */
export const extensionOf = (fileName: string): string | null => {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1).toLowerCase();
};

/** Content types a server names, by the built-in category they belong to. */
const CONTENT_TYPES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^video\//, "video"],
  [/^audio\//, "music"],
  [/^image\//, "images"],
  [
    /^application\/(?:pdf|rtf|epub\+zip|msword|vnd\.ms-(?:excel|powerpoint)|vnd\.oasis\.opendocument\.|vnd\.openxmlformats-officedocument\.)/,
    "documents",
  ],
  [/^text\/(?:plain|csv|markdown)/, "documents"],
  [
    /^application\/(?:zip|gzip|x-(?:gzip|tar|bzip2?|xz|7z-compressed|rar-compressed|iso9660-image|apple-diskimage)|vnd\.rar|zstd)/,
    "compressed",
  ],
  [
    /^application\/(?:x-msdownload|x-msi|x-dosexec|vnd\.microsoft\.portable-executable|vnd\.debian\.binary-package|x-debian-package|x-rpm|vnd\.android\.package-archive|java-archive)/,
    "programs",
  ],
];

/** What is known of a download when its category is told. */
export interface Clues {
  /** Its file's name, or as much as its address says; `null` while unknown. */
  readonly fileName: string | null;
  /** What its server says it is, when asked. */
  readonly contentType?: string | null;
  /** What a streaming site's download takes; `null` for a file. */
  readonly media?: Pick<Media, "kind"> | null;
}

/**
 * The id of the category a download belongs to: by its file's extension
 * first, then by what is taken from a streaming site, then by the content
 * type; {@link OTHER} when nothing says.
 */
export const detectCategory = (categories: ReadonlyArray<Category>, clues: Clues): string => {
  const extension = clues.fileName === null ? null : extensionOf(clues.fileName);
  const byExtension =
    extension === null
      ? undefined
      : categories.find((category) => category.extensions.includes(extension));
  if (byExtension !== undefined) return byExtension.id;
  if (clues.media) return clues.media.kind === "audio" ? "music" : "video";
  const type = clues.contentType?.toLowerCase() ?? "";
  return CONTENT_TYPES.find(([pattern]) => pattern.test(type))?.[1] ?? OTHER;
};

/** Splits typed extensions at commas and spaces: lower case, without their dots or repeats. */
export const parseExtensions = (text: string): ReadonlyArray<string> => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .map((extension) => extension.replace(/^\*?\.+/, "").toLowerCase())
      .filter(Boolean),
  ),
];

/** What is wrong with a category's fields, and with which one. */
export interface CategoryProblem {
  readonly field: "name" | "extensions" | "folder";
  /** Safe to show. */
  readonly reason: string;
}

const EXTENSION = /^[a-z0-9][a-z0-9_+-]*$/;

/** What stops `folder` from being one plain, visible folder name; `null` when nothing does. */
export const folderProblem = (folder: string): string | null => {
  if (/[/\\]/.test(folder)) return "One folder name, without / or \\";
  if (/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(folder)) {
    return "The folder's name has a character that can't be shown";
  }
  if (folder.startsWith(".")) return "A folder's name can't start with a dot";
  if (/[.\s]$/.test(folder)) return "A folder's name can't end with a dot or a space";
  if (new TextEncoder().encode(folder).length > CATEGORY_LIMITS.folderBytes) {
    return "The folder's name is too long";
  }
  return null;
};

/** A category's fields as they are kept: trimmed, its extensions clean and once each. */
export const tidyCategory = ({ name, icon, extensions, folder }: CategoryFields) => ({
  name: name.trim(),
  icon,
  extensions: parseExtensions(extensions.join(" ")),
  folder: folder.trim(),
});

/**
 * What is wrong with a category's fields, tidied as {@link tidyCategory}
 * does; `null` when it can be kept. The server refuses by it, and the form
 * shows the same words before asking.
 *
 * @param id - The category being changed; `null` for a new one.
 */
export const categoryProblem = (
  { name, extensions, folder }: CategoryFields,
  id: string | null,
  categories: ReadonlyArray<Category>,
): CategoryProblem | null => {
  const others = categories.filter((category) => category.id !== id);
  if (name === "") return { field: "name", reason: "Give it a name" };
  if (name.length > CATEGORY_LIMITS.nameLength) {
    return { field: "name", reason: `At most ${CATEGORY_LIMITS.nameLength} characters` };
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    return { field: "name", reason: "The name has a character that can't be shown" };
  }
  if (others.some((category) => category.name.toLowerCase() === name.toLowerCase())) {
    return { field: "name", reason: `There is a category named ${name} already` };
  }
  if (id === OTHER && extensions.length > 0) {
    return { field: "extensions", reason: "This category takes whatever no other one does" };
  }
  if (extensions.length > CATEGORY_LIMITS.extensions) {
    return { field: "extensions", reason: `At most ${CATEGORY_LIMITS.extensions} extensions` };
  }
  for (const extension of extensions) {
    if (extension.includes(".")) {
      const last = extension.slice(extension.lastIndexOf(".") + 1);
      return {
        field: "extensions",
        reason: `Only the last part counts: ${last}, not ${extension}`,
      };
    }
    if (!EXTENSION.test(extension) || extension.length > CATEGORY_LIMITS.extensionLength) {
      return { field: "extensions", reason: `${extension} is not a file extension` };
    }
    const owner = others.find((category) => category.extensions.includes(extension));
    if (owner !== undefined) {
      return { field: "extensions", reason: `${extension} belongs to ${owner.name}` };
    }
  }
  const reason = folderProblem(folder);
  return reason === null ? null : { field: "folder", reason };
};

/** No category has this id. */
export class CategoryNotFound extends Schema.TaggedError<CategoryNotFound>()("CategoryNotFound", {
  id: Schema.String,
}) {}

/** The category can't be kept so, or can't be deleted. `reason` is safe to show. */
export class CategoryRefused extends Schema.TaggedError<CategoryRefused>()("CategoryRefused", {
  reason: Schema.String,
}) {}
