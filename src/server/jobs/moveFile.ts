/** Moving finished files into the download folder and between the category folders in it. */
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

import { folderProblem } from "../../domain/Category.ts";
import { numberedFileName } from "./fileName.ts";

/** Errors of filesystems that have no hard links. */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

/** The `code` of a system error, such as `ENOENT`; empty for anything else. */
export const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

/**
 * Moves `source` to `target` only if `target` does not exist.
 *
 * @param ownsSource - The caller deletes `source` afterwards if it could not be
 *   removed. Otherwise the move is undone and throws, so no copy is left behind.
 */
const moveExclusive = (source: string, target: string, ownsSource: boolean): boolean => {
  let linked = false;
  try {
    linkSync(source, target);
    linked = true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "EEXIST") return false;
    if (!NO_HARD_LINKS.has(code)) throw error;
  }
  if (linked) {
    try {
      unlinkSync(source);
    } catch (error) {
      if (!ownsSource && errorCode(error) !== "ENOENT") {
        unlinkSync(target);
        throw error;
      }
    }
    return true;
  }
  try {
    // Claim the name first: `rename` alone would replace an existing file.
    closeSync(openSync(target, "wx"));
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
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
 * A category's folder inside the download folder, made if it is not there.
 * A link is refused, so no file ever leaves the download folder.
 *
 * @param directory - The download folder.
 * @param folder - One plain name; empty for the download folder itself.
 * @throws When the folder can't be used.
 */
const openFolder = (directory: string, folder: string): string => {
  if (folder === "") return directory;
  if (folderProblem(folder) !== null) throw new Error("Not a folder in the download folder");
  const path = join(directory, folder);
  mkdirSync(path, { recursive: true });
  // Not followed: a link to a folder is not one.
  if (!lstatSync(path).isDirectory()) throw new Error("The category's folder is not a folder");
  return path;
};

/**
 * Moves a file into a category's folder under a free name: `name`, or with a
 * counter, `name (1).ext`. Synchronous, so it cannot be interrupted halfway.
 *
 * @param options.before - Called with each name just before it is tried.
 * @param options.ownsSource - The caller deletes `source` afterwards if the move
 *   could not, as with a staging folder. Without it such a move is undone and throws.
 * @returns The name it got.
 */
export const moveInto = (
  source: string,
  directory: string,
  folder: string,
  name: string,
  options: { readonly before?: (fileName: string) => void; readonly ownsSource?: boolean } = {},
): string => {
  const target = openFolder(directory, folder);
  for (let n = 0; n < 10_000; n += 1) {
    const fileName = n === 0 ? name : numberedFileName(name, n);
    options.before?.(fileName);
    if (moveExclusive(source, join(target, fileName), options.ownsSource === true)) return fileName;
  }
  throw new Error("No free file name");
};
