import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deletePublishedFile } from "./publishedFile.ts";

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

/** Hoard refused, saying why. */
const refused = { kind: "refused" } as const;

describe("deleting a finished job's file", () => {
  test("deletes a regular file inside the download folder", () => {
    const { downloads } = folders();
    expect(deletePublishedFile(downloads, "inside.bin")).toEqual({ kind: "deleted" });
    expect(existsSync(join(downloads, "inside.bin"))).toBe(false);
  });

  test("a file that is gone, or never had a name, is missing, not an error", () => {
    const { downloads, root } = folders();
    expect(deletePublishedFile(downloads, "gone.bin")).toEqual({ kind: "missing" });
    expect(deletePublishedFile(downloads, null)).toEqual({ kind: "missing" });
    expect(deletePublishedFile(join(root, "no-such-folder"), "inside.bin")).toEqual({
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
    expect(deletePublishedFile(downloads, fileName)).toMatchObject(refused);
    expect(existsSync(secret)).toBe(true);
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
  });

  test("refuses a link that escapes the folder, keeping the link and its target", () => {
    const { downloads, secret } = folders();
    symlinkSync(secret, join(downloads, "escape.txt"));
    expect(deletePublishedFile(downloads, "escape.txt")).toMatchObject(refused);
    expect(existsSync(secret)).toBe(true);
    expect(lstatSync(join(downloads, "escape.txt")).isSymbolicLink()).toBe(true);
  });

  test("refuses a link even to a file inside the folder", () => {
    const { downloads } = folders();
    symlinkSync(join(downloads, "inside.bin"), join(downloads, "alias.bin"));
    expect(deletePublishedFile(downloads, "alias.bin")).toMatchObject(refused);
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
  });

  test("refuses a folder", () => {
    const { downloads } = folders();
    mkdirSync(join(downloads, "album"));
    writeFileSync(join(downloads, "album", "track.mp3"), "x");
    expect(deletePublishedFile(downloads, "album")).toMatchObject(refused);
    expect(existsSync(join(downloads, "album", "track.mp3"))).toBe(true);
  });

  test("works when the download folder itself is a link, such as a mount", () => {
    const { downloads, root } = folders();
    const linked = join(root, "linked-downloads");
    symlinkSync(downloads, linked);
    expect(deletePublishedFile(linked, "inside.bin")).toEqual({ kind: "deleted" });
    expect(existsSync(join(downloads, "inside.bin"))).toBe(false);
  });

  // Root may delete anything, so the permission check means nothing there.
  test.skipIf(process.getuid?.() === 0)(
    "a file that cannot be deleted is an error, not missing",
    () => {
      const { downloads } = folders();
      chmodSync(downloads, 0o500);
      try {
        expect(() => deletePublishedFile(downloads, "inside.bin")).toThrow();
      } finally {
        chmodSync(downloads, 0o700);
      }
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    },
  );
});
