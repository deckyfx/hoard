import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { folderProblem } from "../../domain/Category.ts";
import { errorCode, moveInto } from "./moveFile.ts";

/** What became of a finished job's file that was asked to be deleted. */
export type FileDeletion =
  | { readonly kind: "deleted" }
  /** It was not there: already deleted or moved by someone else. Not an error. */
  | { readonly kind: "missing" }
  /** Hoard may not touch it; nothing was touched. `reason` is safe to show. */
  | { readonly kind: "refused"; readonly reason: string };

/** Where a finished job's file is: the folder and the name stored with the job. */
export interface StoredFile {
  /** Inside the download folder; empty for that folder itself. */
  readonly folder: string;
  readonly fileName: string | null;
}

const refused = (reason: string) => ({ kind: "refused", reason }) as const;

/** Errors that mean the path is not there. */
const GONE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/**
 * Runs `read`, or answers `null` when what it reads is not there. Any other
 * error (permissions, I/O) is thrown: it is not proof that the file is gone.
 */
const unlessGone = <A>(read: () => A): A | null => {
  try {
    return read();
  } catch (error) {
    if (GONE.has(errorCode(error))) return null;
    throw error;
  }
};

/** Where a finished job's file is, if Hoard may touch it. */
export type FileCheck =
  | { readonly kind: "file"; readonly path: string }
  | Exclude<FileDeletion, { readonly kind: "deleted" }>;

/**
 * Finds the file a finished job published, only if it lies inside the download
 * folder: the stored folder and name must each be one plain name, as Hoard
 * publishes them, looked up in the download folder's real path; a link or anything but a regular file is
 * refused, wherever it points. A file that is not there is `missing`, not a
 * failure. Errors other than "not there" (permissions, I/O) are thrown.
 *
 * @param directory - The download folder; it may itself be a link, such as a mount.
 */
export const checkPublishedFile = (
  directory: string,
  { folder: inside, fileName }: StoredFile,
): FileCheck => {
  if (fileName === null || fileName === "") return { kind: "missing" };
  // One plain name: no separator, so no `..` step and no absolute path, and no
  // leading dot, so never Hoard's own `.hoard` folder. Published names are all like this.
  if (/[/\\\u0000]/.test(fileName) || fileName.startsWith(".") || folderProblem(inside) !== null) {
    return refused("The file's name leads outside the download folder");
  }
  const folder = unlessGone(() => realpathSync(directory));
  if (folder === null) return { kind: "missing" };
  if (inside !== "") {
    const stats = unlessGone(() => lstatSync(join(folder, inside)));
    if (stats === null) return { kind: "missing" };
    if (!stats.isDirectory()) return refused("The file's folder is a link or not a folder");
  }
  const target = join(folder, inside, fileName);
  const stats = unlessGone(() => lstatSync(target));
  if (stats === null) return { kind: "missing" };
  // A link is never followed: its target may be anywhere, inside the folder or not.
  if (stats.isSymbolicLink()) return refused("The file is a link, which Hoard does not touch");
  if (!stats.isFile()) return refused("It is not a regular file, which Hoard does not touch");
  return { kind: "file", path: target };
};

/**
 * Deletes the file a finished job published, checked as {@link checkPublishedFile}
 * checks it, just before it is deleted.
 *
 * @param directory - The download folder; it may itself be a link, such as a mount.
 */
export const deletePublishedFile = (directory: string, file: StoredFile): FileDeletion => {
  const check = checkPublishedFile(directory, file);
  if (check.kind !== "file") return check;
  // Gone between the check and now: someone else deleted it first.
  const unlinked = unlessGone(() => {
    unlinkSync(check.path);
    return true;
  });
  return unlinked === null ? { kind: "missing" } : { kind: "deleted" };
};

/** What became of a finished job's file that was to move to another folder. */
export type FileMove =
  | { readonly kind: "moved"; readonly fileName: string }
  | Exclude<FileDeletion, { readonly kind: "deleted" }>;

/**
 * Moves the file a finished job published to another folder of the download
 * folder, checked as {@link checkPublishedFile} checks it. A name taken there
 * gets a counter.
 *
 * @param to - The folder it goes to; empty for the download folder itself.
 * @param name - The name it takes there; the one it has when left out.
 */
export const movePublishedFile = (
  directory: string,
  file: StoredFile,
  to: string,
  name: string | null = file.fileName,
): FileMove => {
  const check = checkPublishedFile(directory, file);
  if (check.kind !== "file" || name === null) {
    return check.kind === "file" ? { kind: "missing" } : check;
  }
  return { kind: "moved", fileName: moveInto(check.path, directory, to, name) };
};
