/** What kind of file a name is, by its extension, for the tile beside it in a list. */
import type { IconName } from "../../ui/icons.ts";

/** The kinds a tile tells apart. */
export type FileKind =
  "archive" | "disc" | "video" | "audio" | "image" | "document" | "program" | "package" | "other";

/** Extensions of each kind, lower case, without the dot. */
const EXTENSIONS: ReadonlyArray<readonly [FileKind, ReadonlyArray<string>]> = [
  ["archive", ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "lz", "lzma", "cab"]],
  ["disc", ["iso", "img", "dmg", "vhd", "vhdx", "qcow2", "vmdk"]],
  ["video", ["mkv", "mp4", "m4v", "mov", "avi", "webm", "wmv", "flv", "mpg", "mpeg", "ts"]],
  ["audio", ["mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "wma", "aiff"]],
  ["image", ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "tif", "tiff", "heic"]],
  [
    "document",
    ["pdf", "txt", "md", "doc", "docx", "odt", "rtf", "epub", "xls", "xlsx", "csv", "ppt", "pptx"],
  ],
  ["program", ["exe", "msi", "app", "bat", "sh", "run", "bin", "appimage"]],
  ["package", ["deb", "rpm", "apk", "pkg", "snap", "flatpak", "jar", "whl", "crx", "xpi"]],
];

const BY_EXTENSION: ReadonlyMap<string, FileKind> = new Map(
  EXTENSIONS.flatMap(([kind, list]) => list.map((extension) => [extension, kind] as const)),
);

/**
 * The kind of `fileName`, from its last extension. `.tar.gz` is an archive by
 * `gz`. A name without one, or with an unknown one, is `other`.
 */
export const fileKind = (fileName: string): FileKind => {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return "other";
  return BY_EXTENSION.get(fileName.slice(dot + 1).toLowerCase()) ?? "other";
};

/** How a kind is drawn: its icon, the tint of its tile and words for screen readers. */
export interface KindLook {
  readonly icon: IconName;
  readonly tint: string;
  readonly label: string;
}

/** Tints are soft in both themes and never the only cue: the icon differs too. */
export const KIND_LOOK: Readonly<Record<FileKind, KindLook>> = {
  archive: {
    icon: "fileArchive",
    tint: "bg-amber-100 text-amber-700 ring-amber-200 dark:bg-amber-400/12 dark:text-amber-300 dark:ring-amber-400/20",
    label: "Archive",
  },
  disc: {
    icon: "fileDisc",
    tint: "bg-indigo-100 text-indigo-700 ring-indigo-200 dark:bg-indigo-400/12 dark:text-indigo-300 dark:ring-indigo-400/20",
    label: "Disc image",
  },
  video: {
    icon: "fileVideo",
    tint: "bg-violet-100 text-violet-700 ring-violet-200 dark:bg-violet-400/12 dark:text-violet-300 dark:ring-violet-400/20",
    label: "Video",
  },
  audio: {
    icon: "fileAudio",
    tint: "bg-pink-100 text-pink-700 ring-pink-200 dark:bg-pink-400/12 dark:text-pink-300 dark:ring-pink-400/20",
    label: "Audio",
  },
  image: {
    icon: "fileImage",
    tint: "bg-sky-100 text-sky-700 ring-sky-200 dark:bg-sky-400/12 dark:text-sky-300 dark:ring-sky-400/20",
    label: "Image",
  },
  document: {
    icon: "fileDocument",
    tint: "bg-red-100 text-red-700 ring-red-200 dark:bg-red-400/12 dark:text-red-300 dark:ring-red-400/20",
    label: "Document",
  },
  program: {
    icon: "fileProgram",
    tint: "bg-teal-100 text-teal-700 ring-teal-200 dark:bg-teal-400/12 dark:text-teal-300 dark:ring-teal-400/20",
    label: "Program",
  },
  package: {
    icon: "filePackage",
    tint: "bg-orange-100 text-orange-700 ring-orange-200 dark:bg-orange-400/12 dark:text-orange-300 dark:ring-orange-400/20",
    label: "Package",
  },
  other: {
    icon: "file",
    tint: "bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-400/12 dark:text-slate-300 dark:ring-slate-400/20",
    label: "File",
  },
};
