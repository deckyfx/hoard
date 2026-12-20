import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

import { numberedFileName, sanitizeFileName } from "../jobs/fileName.ts";

/** aria2 keeps the state of `name` in `name.aria2` until the file is complete. */
const CONTROL_SUFFIX = ".aria2";

/** Errors of filesystems that have no hard links. */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

/**
 * The private folder a job downloads into. It is on the same filesystem as the
 * download folder, so the finished file moves in one step.
 */
export const stagingDirectory = (directory: string, jobId: string): string => {
  if (!/^[A-Za-z0-9-]+$/.test(jobId)) throw new Error("Job id is not a safe folder name");
  return join(directory, ".hoard", "partial", jobId);
};

/** Files in a staging folder that are not control files of another entry. */
const dataFiles = (entries: ReadonlyArray<string>): ReadonlyArray<string> =>
  entries.filter(
    (entry) =>
      !(entry.endsWith(CONTROL_SUFFIX) && entries.includes(entry.slice(0, -CONTROL_SUFFIX.length))),
  );

/** The name of the file being downloaded, if aria2 has created it. */
export const partialFileName = (staging: string): string | null =>
  dataFiles(readdirSync(staging))[0] ?? null;

/**
 * Creates the staging folder and returns the name of a file that can safely be
 * continued. A file without its control file may have holes, because aria2
 * writes several ranges at once, so it is deleted.
 */
export const prepareStaging = (staging: string): string | null => {
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const entries = readdirSync(staging);
  const [name, ...others] = dataFiles(entries);
  if (name !== undefined && others.length === 0 && entries.includes(name + CONTROL_SUFFIX)) {
    return name;
  }
  for (const entry of entries) rmSync(join(staging, entry), { recursive: true, force: true });
  return null;
};

/** Deletes a job's partial files. */
export const removeStaging = (staging: string): void =>
  rmSync(staging, { recursive: true, force: true });

/** Moves `source` to `target` only if `target` does not exist. */
const moveExclusive = (source: string, target: string): boolean => {
  let linked = false;
  try {
    linkSync(source, target);
    linked = true;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "EEXIST") return false;
    if (!NO_HARD_LINKS.has(code)) throw error;
  }
  if (linked) {
    // The file is at `target` now, so nothing from here on may fail the move.
    try {
      unlinkSync(source);
    } catch {
      // Removing the staging folder, which follows, deletes it or reports.
    }
    return true;
  }
  try {
    // Claim the name first: `rename` alone would replace an existing file.
    closeSync(openSync(target, "wx"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
  try {
    renameSync(source, target);
  } catch (error) {
    // The claim is an empty file, which must not look like a download.
    rmSync(target, { force: true });
    throw error;
  }
  return true;
};

/**
 * Moves the finished file into the download folder under a free name and
 * removes the staging folder. Synchronous, so it cannot be interrupted halfway.
 */
export const publishStaged = (
  staging: string,
  directory: string,
): { readonly fileName: string; readonly sizeBytes: number } => {
  const entries = readdirSync(staging);
  const [entry, ...others] = entries;
  if (entry === undefined || others.length > 0) throw new Error("The download left no single file");
  const source = join(staging, entry);
  const stats = lstatSync(source);
  if (!stats.isFile()) throw new Error("The download is not a regular file");

  const name = sanitizeFileName(entry) ?? "download";
  for (let n = 0; n < 10_000; n += 1) {
    const fileName = n === 0 ? name : numberedFileName(name, n);
    if (moveExclusive(source, join(directory, fileName))) {
      // The file is published now; a folder left behind must not undo that.
      try {
        removeStaging(staging);
      } catch {
        console.warn(`Could not remove the staging folder ${staging}`);
      }
      return { fileName, sizeBytes: stats.size };
    }
  }
  throw new Error("No free file name");
};
