import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** What became of a finished job's file that was asked to be deleted. */
export type FileDeletion =
  | { readonly kind: "deleted" }
  /** It was not there: already deleted or moved by someone else. Not an error. */
  | { readonly kind: "missing" }
  /** Hoard may not delete it; nothing was touched. `reason` is safe to show. */
  | { readonly kind: "refused"; readonly reason: string };

const refused = (reason: string) => ({ kind: "refused", reason }) as const;

/** The `code` of a system error, such as `ENOENT`; empty for anything else. */
const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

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

/** Where a finished job's file is, if Hoard may delete it. */
export type FileCheck =
  | { readonly kind: "file"; readonly path: string }
  | Exclude<FileDeletion, { readonly kind: "deleted" }>;

/**
 * Finds the file a finished job published, only if it lies inside the download
 * folder: the stored name must be one plain name, as Hoard publishes it, and is
 * looked up in the folder's real path; a link or anything but a regular file is
 * refused, wherever it points. A file that is not there is `missing`, not a
 * failure. Errors other than "not there" (permissions, I/O) are thrown.
 *
 * @param directory - The download folder; it may itself be a link, such as a mount.
 * @param fileName - The name stored with the job.
 */
export const checkPublishedFile = (directory: string, fileName: string | null): FileCheck => {
  if (fileName === null || fileName === "") return { kind: "missing" };
  // One plain name: no separator, so no `..` step and no absolute path, and no
  // leading dot, so never Hoard's own `.hoard` folder. Published names are all like this.
  if (/[/\\\u0000]/.test(fileName) || fileName.startsWith(".")) {
    return refused("The file's name leads outside the download folder");
  }
  const folder = unlessGone(() => realpathSync(directory));
  if (folder === null) return { kind: "missing" };
  const target = join(folder, fileName);
  const stats = unlessGone(() => lstatSync(target));
  if (stats === null) return { kind: "missing" };
  // A link is never followed: its target may be anywhere, inside the folder or not.
  if (stats.isSymbolicLink()) return refused("The file is a link, which Hoard does not delete");
  if (!stats.isFile()) return refused("It is not a regular file, which Hoard does not delete");
  return { kind: "file", path: target };
};

/**
 * Deletes the file a finished job published, checked as {@link checkPublishedFile}
 * checks it, just before it is deleted.
 *
 * @param directory - The download folder; it may itself be a link, such as a mount.
 * @param fileName - The name stored with the job.
 */
export const deletePublishedFile = (directory: string, fileName: string | null): FileDeletion => {
  const check = checkPublishedFile(directory, fileName);
  if (check.kind !== "file") return check;
  // Gone between the check and now: someone else deleted it first.
  const unlinked = unlessGone(() => {
    unlinkSync(check.path);
    return true;
  });
  return unlinked === null ? { kind: "missing" } : { kind: "deleted" };
};
