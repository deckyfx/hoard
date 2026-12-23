import { lstatSync, realpathSync, type Stats, unlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * Which file a finished job published, as the file system tells it apart: the
 * device and inode, with the size and modification time, so a file that took
 * over the name later, or the same file changed since, is not taken for it.
 */
export interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

/** What became of a finished job's file that was asked to be deleted. */
export type FileDeletion =
  | { readonly kind: "deleted" }
  /** It was not there: already deleted or moved by someone else. Not an error. */
  | { readonly kind: "missing" }
  /**
   * A file is there, but nothing proves it is the one the job published: it
   * differs from the recorded identity, or none was recorded. It is left alone.
   */
  | { readonly kind: "kept" }
  /** Hoard may not delete it; nothing was touched. `reason` is safe to show. */
  | { readonly kind: "refused"; readonly reason: string };

/** Where a stored name leads inside the download folder. */
type Located =
  | { readonly kind: "missing" }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "file"; readonly path: string; readonly stats: Stats };

const refused = (reason: string): Extract<Located, { kind: "refused" }> => ({
  kind: "refused",
  reason,
});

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

/**
 * Finds the regular file a stored name leads to, only inside the download
 * folder: the name must be one plain name, as Hoard publishes it, and is looked
 * up in the folder's real path; a link or anything but a regular file is
 * refused, wherever it points. Errors other than "not there" are thrown.
 */
const locate = (directory: string, fileName: string | null): Located => {
  if (fileName === null || fileName === "") return { kind: "missing" };
  // One plain name: no separator, so no `..` step and no absolute path, and no
  // leading dot, so never Hoard's own `.hoard` folder. Published names are all like this.
  if (/[/\\\u0000]/.test(fileName) || fileName.startsWith(".")) {
    return refused("The file's name leads outside the download folder");
  }
  const folder = unlessGone(() => realpathSync(directory));
  if (folder === null) return { kind: "missing" };
  const path = join(folder, fileName);
  const stats = unlessGone(() => lstatSync(path));
  if (stats === null) return { kind: "missing" };
  // A link is never followed: its target may be anywhere, inside the folder or not.
  if (stats.isSymbolicLink()) return refused("The file is a link, which Hoard does not delete");
  if (!stats.isFile()) return refused("It is not a regular file, which Hoard does not delete");
  return { kind: "file", path, stats };
};

const identityOf = ({ dev, ino, size, mtimeMs }: Stats): FileIdentity => ({
  dev,
  ino,
  size,
  mtimeMs,
});

/**
 * The identity of the file a job just published, to be recorded with it; `null`
 * when the name leads to no regular file inside the folder. Errors other than
 * "not there" (permissions, I/O) are thrown.
 *
 * @param directory - The download folder; it may itself be a link, such as a mount.
 * @param fileName - The name the file was published under.
 */
export const identifyPublishedFile = (
  directory: string,
  fileName: string | null,
): FileIdentity | null => {
  const found = locate(directory, fileName);
  return found.kind === "file" ? identityOf(found.stats) : null;
};

/** Whether two identities name the same, unchanged file. */
const sameIdentity = (a: FileIdentity, b: FileIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

/**
 * Deletes the file a finished job published, only if it lies inside the download
 * folder (see {@link locate}) and is still the very file the job published: its
 * device, inode, size and modification time must all equal `recorded`. A name
 * alone proves nothing: the owner may have deleted the file and a newer job
 * published the name again, a case-insensitive volume maps another spelling to
 * it, or the file was changed since. Such a file, and any file of a job that
 * has no recorded identity (finished before identities were recorded), is
 * `kept`. A file that is not there is `missing`, not a failure. Errors other
 * than "not there" (permissions, I/O) are thrown.
 *
 * @param directory - The download folder; it may itself be a link, such as a mount.
 * @param fileName - The name stored with the job.
 * @param recorded - The identity recorded when the job published the file.
 */
export const deletePublishedFile = (
  directory: string,
  fileName: string | null,
  recorded: FileIdentity | null,
): FileDeletion => {
  const found = locate(directory, fileName);
  if (found.kind !== "file") return found;
  if (recorded === null || !sameIdentity(identityOf(found.stats), recorded)) {
    return { kind: "kept" };
  }
  // Gone between the check and now: someone else deleted it first.
  const unlinked = unlessGone(() => {
    unlinkSync(found.path);
    return true;
  });
  return unlinked === null ? { kind: "missing" } : { kind: "deleted" };
};
