import { afterEach, describe, expect, test } from "bun:test";
import {
  readdirSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deletePublishedFile, movePublishedFile } from "./publishedFile.ts";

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
    expect(deletePublishedFile(downloads, { folder: "", fileName: "inside.bin" })).toEqual({
      kind: "deleted",
    });
    expect(existsSync(join(downloads, "inside.bin"))).toBe(false);
  });

  test("a file that is gone, or never had a name, is missing, not an error", () => {
    const { downloads, root } = folders();
    expect(deletePublishedFile(downloads, { folder: "", fileName: "gone.bin" })).toEqual({
      kind: "missing",
    });
    expect(deletePublishedFile(downloads, { folder: "", fileName: null })).toEqual({
      kind: "missing",
    });
    expect(
      deletePublishedFile(join(root, "no-such-folder"), {
        folder: "",
        fileName: "inside.bin",
      }),
    ).toEqual({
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
    expect(deletePublishedFile(downloads, { folder: "", fileName })).toMatchObject(refused);
    expect(existsSync(secret)).toBe(true);
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
  });

  test("refuses a link that escapes the folder, keeping the link and its target", () => {
    const { downloads, secret } = folders();
    symlinkSync(secret, join(downloads, "escape.txt"));
    expect(deletePublishedFile(downloads, { folder: "", fileName: "escape.txt" })).toMatchObject(
      refused,
    );
    expect(existsSync(secret)).toBe(true);
    expect(lstatSync(join(downloads, "escape.txt")).isSymbolicLink()).toBe(true);
  });

  test("refuses a link even to a file inside the folder", () => {
    const { downloads } = folders();
    symlinkSync(join(downloads, "inside.bin"), join(downloads, "alias.bin"));
    expect(deletePublishedFile(downloads, { folder: "", fileName: "alias.bin" })).toMatchObject(
      refused,
    );
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
  });

  test("refuses a folder", () => {
    const { downloads } = folders();
    mkdirSync(join(downloads, "album"));
    writeFileSync(join(downloads, "album", "track.mp3"), "x");
    expect(deletePublishedFile(downloads, { folder: "", fileName: "album" })).toMatchObject(
      refused,
    );
    expect(existsSync(join(downloads, "album", "track.mp3"))).toBe(true);
  });

  test("works when the download folder itself is a link, such as a mount", () => {
    const { downloads, root } = folders();
    const linked = join(root, "linked-downloads");
    symlinkSync(downloads, linked);
    expect(deletePublishedFile(linked, { folder: "", fileName: "inside.bin" })).toEqual({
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
        expect(() =>
          deletePublishedFile(downloads, { folder: "", fileName: "inside.bin" }),
        ).toThrow();
      } finally {
        chmodSync(downloads, 0o700);
      }
      expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    },
  );
});

describe("a file in a category's folder", () => {
  const stored = { folder: "Video", fileName: "a.bin" };

  test("is deleted there, and the one of the same name elsewhere is not", () => {
    const { downloads } = folders();
    mkdirSync(join(downloads, "Video"));
    writeFileSync(join(downloads, "Video", "inside.bin"), "video");
    expect(deletePublishedFile(downloads, { folder: "Video", fileName: "inside.bin" })).toEqual({
      kind: "deleted",
    });
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    expect(deletePublishedFile(downloads, { folder: "Gone", fileName: "a.bin" })).toEqual({
      kind: "missing",
    });
  });

  test("is left alone behind a folder that is a link, or a folder elsewhere", () => {
    const { downloads, outside, secret } = folders();
    symlinkSync(outside, join(downloads, "Linked"));
    for (const folder of ["Linked", "../outside", "..", ".hoard"]) {
      const file = { folder, fileName: "secret.txt" };
      expect(deletePublishedFile(downloads, file)).toMatchObject(refused);
      expect(movePublishedFile(downloads, file, "")).toMatchObject(refused);
    }
    expect(existsSync(secret)).toBe(true);
  });

  test("moves to another folder, made when missing, with a counter for a taken name", () => {
    const { downloads } = folders();
    const inside = { folder: "", fileName: "inside.bin" };
    mkdirSync(join(downloads, "Music"));
    writeFileSync(join(downloads, "Music", "inside.bin"), "first");
    expect(movePublishedFile(downloads, inside, "Music")).toEqual({
      kind: "moved",
      fileName: "inside (1).bin",
    });
    expect(readFileSync(join(downloads, "Music", "inside.bin"), "utf8")).toBe("first");
    const there = { folder: "Music", fileName: "inside (1).bin" };
    expect(movePublishedFile(downloads, there, "New")).toEqual({
      kind: "moved",
      fileName: "inside (1).bin",
    });
    expect(readFileSync(join(downloads, "New", "inside (1).bin"), "utf8")).toBe("inside");
  });

  test("that is gone is missing, and no folder is made for it", () => {
    const { downloads } = folders();
    expect(movePublishedFile(downloads, stored, "Music")).toEqual({ kind: "missing" });
    expect(existsSync(join(downloads, "Music"))).toBe(false);
  });

  test("never moves through a link that stands for the folder", () => {
    const { downloads, outside } = folders();
    symlinkSync(outside, join(downloads, "Video"));
    const inside = { folder: "", fileName: "inside.bin" };
    expect(() => movePublishedFile(downloads, inside, "Video")).toThrow();
    expect(existsSync(join(downloads, "inside.bin"))).toBe(true);
    expect(existsSync(join(outside, "inside.bin"))).toBe(false);
  });

  // Root may remove files from a read-only folder.
  test.skipIf(process.getuid?.() === 0)("that can't leave its folder leaves no copy", () => {
    const { downloads } = folders();
    const video = join(downloads, "Video");
    mkdirSync(video);
    writeFileSync(join(video, "a.bin"), "video");
    chmodSync(video, 0o555);
    try {
      expect(() => movePublishedFile(downloads, stored, "Music")).toThrow();
      expect(readdirSync(join(downloads, "Music"))).toEqual([]);
      expect(existsSync(join(video, "a.bin"))).toBe(true);
    } finally {
      chmodSync(video, 0o755);
    }
  });
});
