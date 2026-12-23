import { afterEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deletePublishedFile, identifyPublishedFile } from "./publishedFile.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

/** A download folder with a file `inside.bin`, next to a folder `outside` holding `secret.txt`. */
const folders = () => {
  const root = mkdtempSync(join(tmpdir(), "hoard-published-"));
  roots.push(root);
  const downloads = join(root, "downloads");
  const outside = join(root, "outside");
  mkdirSync(downloads);
  mkdirSync(outside);
  writeFileSync(join(downloads, "inside.bin"), "inside");
  writeFileSync(join(outside, "secret.txt"), "secret");
  return { root, downloads, outside, secret: join(outside, "secret.txt") };
};

/** The identity of `inside.bin` as a publish would record it. */
const published = (downloads: string) => identifyPublishedFile(downloads, "inside.bin");

/** Hoard refused, saying why. */
const refused = { kind: "refused" } as const;

describe("deleting a finished job's file", () => {
  test("deletes a regular file inside the download folder", () => {
    const { downloads } = folders();
    expect(deletePublishedFile(downloads, "inside.bin", published(downloads))).toEqual({
      kind: "deleted",
    });
    expect(existsSync(join(downloads, "inside.bin"))).toBe(false);
  });

  test("a file that is gone, or never had a name, is missing, not an error", () => {
    const { downloads, root } = folders();
    expect(deletePublishedFile(downloads, "gone.bin", null)).toEqual({ kind: "missing" });
    expect(deletePublishedFile(downloads, null, null)).toEqual({ kind: "missing" });
    expect(deletePublishedFile(join(root, "no-such-folder"), "inside.bin", null)).toEqual({
      kind: "missing",
    });
  });

  test.each([
    ["a parent step", "../outside/secret.txt"],
    ["a parent step that comes back", "x/../../outside/secret.txt"],
    ["a lone parent step", ".."],
    ["an absolute path", "/etc/hostname"],
    ["a path to the outside file", "PLACEHOLDER"],
    ["a sub folder", "sub/inside.bin"],
    ["a backslash", "..\\outside\\secret.txt"],
    ["Hoard's own folder", ".hoard"],
    ["a hidden file", ".inside.bin"],
  ])("refuses %s, touching nothing", (_, name) => {
    const { downloads, secret } = folders();
    const fileName = name === "PLACEHOLDER" ? secret : name;
    expect(deletePublishedFile(downloads, fileName, null)).toMatchObject(refused);
    expect(existsSync(secret)).toBe(true);
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
  });

  test("refuses a link that escapes the folder, keeping the link and its target", () => {
    const { downloads, secret } = folders();
    symlinkSync(secret, join(downloads, "escape.txt"));
    expect(deletePublishedFile(downloads, "escape.txt", null)).toMatchObject(refused);
    expect(existsSync(secret)).toBe(true);
    expect(lstatSync(join(downloads, "escape.txt")).isSymbolicLink()).toBe(true);
  });

  test("refuses a link even to a file inside the folder", () => {
    const { downloads } = folders();
    symlinkSync(join(downloads, "inside.bin"), join(downloads, "alias.bin"));
    expect(deletePublishedFile(downloads, "alias.bin", published(downloads))).toMatchObject(
      refused,
    );
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
  });

  test("refuses a folder", () => {
    const { downloads } = folders();
    mkdirSync(join(downloads, "album"));
    writeFileSync(join(downloads, "album", "track.mp3"), "x");
    expect(deletePublishedFile(downloads, "album", null)).toMatchObject(refused);
    expect(existsSync(join(downloads, "album", "track.mp3"))).toBe(true);
  });

  test("works when the download folder itself is a link, such as a mount", () => {
    const { downloads, root } = folders();
    const linked = join(root, "linked-downloads");
    symlinkSync(downloads, linked);
    expect(deletePublishedFile(linked, "inside.bin", published(downloads))).toEqual({
      kind: "deleted",
    });
    expect(existsSync(join(downloads, "inside.bin"))).toBe(false);
  });

  // Root may delete anything, so the permission check means nothing there.
  test.skipIf(process.getuid?.() === 0)(
    "a file that cannot be deleted is an error, not missing",
    () => {
      const { downloads } = folders();
      chmodSync(downloads, 0o500);
      try {
        expect(() => deletePublishedFile(downloads, "inside.bin", published(downloads))).toThrow();
      } finally {
        chmodSync(downloads, 0o700);
      }
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    },
  );

  describe("only the file the job published", () => {
    test("a file without a recorded identity is kept", () => {
      const { downloads } = folders();
      expect(deletePublishedFile(downloads, "inside.bin", null)).toEqual({ kind: "kept" });
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    });

    test("a newer file published under the name after the first was deleted is kept", () => {
      const { downloads } = folders();
      const first = published(downloads);
      rmSync(join(downloads, "inside.bin"));
      writeFileSync(join(downloads, "inside.bin"), "newer job");
      expect(deletePublishedFile(downloads, "inside.bin", first)).toEqual({ kind: "kept" });
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    });

    test("another spelling that a case-insensitive volume maps to another file is kept", () => {
      const { downloads } = folders();
      // The job published `Foo.bin`; the owner deleted it and a newer job published `foo.bin`.
      writeFileSync(join(downloads, "Foo.bin"), "older job");
      const older = identifyPublishedFile(downloads, "Foo.bin");
      rmSync(join(downloads, "Foo.bin"));
      writeFileSync(join(downloads, "foo.bin"), "newer job");
      // On a case-insensitive volume `Foo.bin` now opens `foo.bin`: one inode, two names.
      linkSync(join(downloads, "foo.bin"), join(downloads, "Foo.bin"));
      expect(deletePublishedFile(downloads, "Foo.bin", older)).toEqual({ kind: "kept" });
      expect(lstatSync(join(downloads, "Foo.bin")).nlink).toBe(2);
    });

    test("a file whose modification time changed since it was published is kept", () => {
      const { downloads } = folders();
      const recorded = published(downloads);
      const later = new Date(Date.now() + 60_000);
      utimesSync(join(downloads, "inside.bin"), later, later);
      expect(deletePublishedFile(downloads, "inside.bin", recorded)).toEqual({ kind: "kept" });
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    });

    test("a file whose size changed since it was published is kept", () => {
      const { downloads } = folders();
      const path = join(downloads, "inside.bin");
      // A whole second, which setting the time again reproduces exactly.
      utimesSync(path, 1000, 1000);
      const recorded = published(downloads);
      appendFileSync(path, "more");
      utimesSync(path, 1000, 1000);
      // Only the size differs.
      expect(lstatSync(path).mtimeMs).toBe(recorded?.mtimeMs ?? Number.NaN);
      expect(lstatSync(path).ino).toBe(recorded?.ino ?? Number.NaN);
      expect(deletePublishedFile(downloads, "inside.bin", recorded)).toEqual({ kind: "kept" });
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    });

    test("the identity of a link, a folder or a missing name is not recorded", () => {
      const { downloads, secret } = folders();
      symlinkSync(secret, join(downloads, "escape.txt"));
      mkdirSync(join(downloads, "album"));
      expect(identifyPublishedFile(downloads, "escape.txt")).toBeNull();
      expect(identifyPublishedFile(downloads, "album")).toBeNull();
      expect(identifyPublishedFile(downloads, "gone.bin")).toBeNull();
      expect(identifyPublishedFile(downloads, null)).toBeNull();
    });
  });
});
