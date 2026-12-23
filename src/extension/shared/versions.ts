/** Pure helpers for the extension's and the server's versions. No browser APIs here. */

/** The numeric parts of a version such as `0.1.0` or `v1.2`; a part that isn't a number counts as 0. */
const partsOf = (version: string): ReadonlyArray<number> =>
  version
    .trim()
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .slice(0, 3)
    .map((part) => {
      const value = Number.parseInt(part, 10);
      return Number.isNaN(value) ? 0 : value;
    });

/**
 * Orders two versions by their major, minor and patch numbers.
 *
 * @returns Negative when `a` is older, positive when newer, 0 when the same.
 */
export const compareVersions = (a: string, b: string): number => {
  const left = partsOf(a);
  const right = partsOf(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

/**
 * What to say when the extension and the server carry different versions.
 * Before 1.0 they are released together, so the older one should be updated.
 *
 * @returns The note, or `null` when the versions match.
 */
export const versionNote = (extension: string, server: string): string | null => {
  const order = compareVersions(extension, server);
  if (order === 0) return null;
  return `The extension is ${extension}, the server ${server}: update the ${order < 0 ? "extension" : "server"}.`;
};
