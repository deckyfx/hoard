/** How each category picture is drawn: its icon, the tint of its tile, and its name in the picker. */
import type { CategoryIcon } from "../domain/Category.ts";
import type { IconName } from "./icons.ts";

/** One picture. */
export interface CategoryLook {
  readonly icon: IconName;
  /** Soft in both themes, and never the only cue: the icon differs too. */
  readonly tint: string;
  /** What the picture shows, for the picker. */
  readonly label: string;
}

/** Every picture a category can have. */
export const CATEGORY_LOOK: Readonly<Record<CategoryIcon, CategoryLook>> = {
  video: {
    icon: "fileVideo",
    tint: "bg-violet-100 text-violet-700 ring-violet-200 dark:bg-violet-400/12 dark:text-violet-300 dark:ring-violet-400/20",
    label: "Video",
  },
  music: {
    icon: "fileAudio",
    tint: "bg-pink-100 text-pink-700 ring-pink-200 dark:bg-pink-400/12 dark:text-pink-300 dark:ring-pink-400/20",
    label: "Music",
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
  archive: {
    icon: "fileArchive",
    tint: "bg-amber-100 text-amber-700 ring-amber-200 dark:bg-amber-400/12 dark:text-amber-300 dark:ring-amber-400/20",
    label: "Archive",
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
  disc: {
    icon: "fileDisc",
    tint: "bg-indigo-100 text-indigo-700 ring-indigo-200 dark:bg-indigo-400/12 dark:text-indigo-300 dark:ring-indigo-400/20",
    label: "Disc",
  },
  book: {
    icon: "fileBook",
    tint: "bg-lime-100 text-lime-800 ring-lime-200 dark:bg-lime-400/12 dark:text-lime-300 dark:ring-lime-400/20",
    label: "Book",
  },
  game: {
    icon: "fileGame",
    tint: "bg-fuchsia-100 text-fuchsia-700 ring-fuchsia-200 dark:bg-fuchsia-400/12 dark:text-fuchsia-300 dark:ring-fuchsia-400/20",
    label: "Game",
  },
  code: {
    icon: "fileCode",
    tint: "bg-cyan-100 text-cyan-700 ring-cyan-200 dark:bg-cyan-400/12 dark:text-cyan-300 dark:ring-cyan-400/20",
    label: "Code",
  },
  font: {
    icon: "fileFont",
    tint: "bg-rose-100 text-rose-700 ring-rose-200 dark:bg-rose-400/12 dark:text-rose-300 dark:ring-rose-400/20",
    label: "Font",
  },
  folder: {
    icon: "folder",
    tint: "bg-blue-100 text-blue-700 ring-blue-200 dark:bg-blue-400/12 dark:text-blue-300 dark:ring-blue-400/20",
    label: "Folder",
  },
  star: {
    icon: "star",
    tint: "bg-yellow-100 text-yellow-800 ring-yellow-200 dark:bg-yellow-400/12 dark:text-yellow-300 dark:ring-yellow-400/20",
    label: "Star",
  },
  file: {
    icon: "file",
    tint: "bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-400/12 dark:text-slate-300 dark:ring-slate-400/20",
    label: "File",
  },
};
