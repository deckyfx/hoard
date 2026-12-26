import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  clearStaging,
  isComplete,
  markComplete,
  prepareStaging,
  publishStaged,
  removeJobFiles,
  stageOnly,
  shownFileName,
  stagingDirectory,
} from "./partialFiles.ts";

const warn = spyOn(console, "warn").mockImplementation(() => {});
const folders: string[] = [];

afterEach(() => {
  warn.mockClear();
  for (const directory of folders.splice(0)) {
    const staging = stagingDirectory(directory, "job-1");
    for (const folder of [dirname(staging), staging]) {
      if (existsSync(folder)) chmodSync(folder, 0o700);
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

// Permissions do not stop root, so these cannot fail a removal there.
describe.skipIf(process.getuid?.() === 0)("publishing when cleanup fails", () => {
  test.each([
    ["the staging folder cannot be removed", (staging: string) => dirname(staging)],
    ["the finished file cannot be removed from staging", (staging: string) => staging],
  ])("a file stays published when %s", (_, locked) => {
    const directory = mkdtempSync(join(tmpdir(), "hoard-publish-"));
    folders.push(directory);
    const staging = stagingDirectory(directory, "job-1");
    prepareStaging(staging);
    writeFileSync(join(staging, "a.bin"), "data");
    // Readable, so the file can be linked, but nothing in it can be removed.
    chmodSync(locked(staging), 0o500);

    expect(publishStaged(staging, directory)).toEqual({
      fileName: "a.bin",
      folder: "",
      sizeBytes: 4,
    });
    expect(existsSync(join(directory, "a.bin"))).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("a staging folder that cannot be listed is not taken for a published file", () => {
    const { directory, staging } = stagedDownload();
    // The move fails after the note has named the file.
    chmodSync(directory, 0o500);
    expect(() => publishStaged(staging, directory)).toThrow();
    chmodSync(directory, 0o700);

    chmodSync(dirname(staging), 0o000);
    expect(() => publishStaged(staging, directory)).toThrow();
    chmodSync(dirname(staging), 0o700);

    expect(existsSync(join(directory, "a.bin"))).toBe(false);
    expect(publishStaged(staging, directory).fileName).toBe("a.bin");
    expect(existsSync(join(directory, "a.bin"))).toBe(true);
  });

  test("a folder that cannot be listed only hides the name being shown", () => {
    const { staging } = stagedDownload();
    expect(shownFileName(staging)).toBe("a.bin");

    chmodSync(dirname(staging), 0o000);
    expect(shownFileName(staging)).toBeNull();
    chmodSync(dirname(staging), 0o700);
  });

  test("discard keeps the files when it cannot remove the note", () => {
    const { directory, staging } = stagedDownload();
    const notes = join(directory, ".hoard", "finished");
    chmodSync(notes, 0o500);

    expect(() => removeJobFiles(staging)).toThrow();
    expect(existsSync(join(staging, "a.bin"))).toBe(true);
    chmodSync(notes, 0o700);
  });
});

/** A download folder with one finished transfer staged for `job-1`. */
const stagedDownload = () => {
  const directory = mkdtempSync(join(tmpdir(), "hoard-publish-"));
  folders.push(directory);
  const staging = stagingDirectory(directory, "job-1");
  prepareStaging(staging);
  writeFileSync(join(staging, "a.bin"), "data");
  markComplete(staging);
  return { directory, staging };
};

describe("publishing again", () => {
  test("reports the same file instead of making a copy", () => {
    const { directory, staging } = stagedDownload();
    const first = publishStaged(staging, directory);

    expect(isComplete(staging)).toBe(true);
    expect(publishStaged(staging, directory)).toEqual(first);
    expect(readdirSync(directory).sort()).toEqual([".hoard", "a.bin"]);

    removeJobFiles(staging);
    expect(isComplete(staging)).toBe(false);
    expect(existsSync(join(directory, "a.bin"))).toBe(true);
  });

  test("recognises a move that stopped before the staged link was removed", () => {
    const { directory, staging } = stagedDownload();
    publishStaged(staging, directory);
    prepareStaging(staging);
    linkSync(join(directory, "a.bin"), join(staging, "a.bin"));

    expect(publishStaged(staging, directory).fileName).toBe("a.bin");
    expect(readdirSync(directory).sort()).toEqual([".hoard", "a.bin"]);
  });

  test("two jobs of one name never share a file: the later one gets a counter", () => {
    const { directory, staging } = stagedDownload();
    // A file of that name from outside Hoard is there too.
    writeFileSync(join(directory, "a.bin"), "someone else's");
    const second = stagingDirectory(directory, "job-2");
    prepareStaging(second);
    writeFileSync(join(second, "a.bin"), "other");
    markComplete(second);

    expect(publishStaged(staging, directory).fileName).toBe("a (1).bin");
    expect(publishStaged(second, directory).fileName).toBe("a (2).bin");
    expect(readFileSync(join(directory, "a.bin"), "utf8")).toBe("someone else's");
    expect(readFileSync(join(directory, "a (2).bin"), "utf8")).toBe("other");
  });

  test("takes another name when the noted one belongs to a different file", () => {
    const { directory, staging } = stagedDownload();
    writeFileSync(join(directory, "a.bin"), "someone else's");

    expect(publishStaged(staging, directory).fileName).toBe("a (1).bin");
    expect(publishStaged(staging, directory).fileName).toBe("a (1).bin");
  });

  test("reports the folder it went to, whatever the category says by then", () => {
    const { directory, staging } = stagedDownload();
    const first = publishStaged(staging, directory, () => "Video");
    expect(first).toEqual({ fileName: "a.bin", folder: "Video", sizeBytes: 4 });
    expect(readdirSync(join(directory, "Video"))).toEqual(["a.bin"]);
    expect(publishStaged(staging, directory, () => "Films")).toEqual(first);

    // Stopped before the staged link was removed.
    prepareStaging(staging);
    linkSync(join(directory, "Video", "a.bin"), join(staging, "a.bin"));
    expect(publishStaged(staging, directory, () => "Films")).toEqual(first);
    expect(existsSync(join(directory, "Films"))).toBe(false);
  });

  test("a note from before there were folders is a file in the download folder", () => {
    const { directory, staging } = stagedDownload();
    writeFileSync(join(directory, "a.bin"), "data");
    rmSync(join(staging, "a.bin"));
    writeFileSync(join(directory, ".hoard", "finished", "job-1"), "4\na.bin");
    expect(publishStaged(staging, directory, () => "Video")).toEqual({
      fileName: "a.bin",
      folder: "",
      sizeBytes: 4,
    });
  });

  test("a folder that can't be used keeps the staged file, to be published again", () => {
    const { directory, staging } = stagedDownload();
    writeFileSync(join(directory, "Video"), "a file in the way");
    expect(() => publishStaged(staging, directory, () => "Video")).toThrow();
    expect(() => publishStaged(staging, directory, () => "../up")).toThrow();
    expect(isComplete(staging)).toBe(true);
    expect(publishStaged(staging, directory, () => "").fileName).toBe("a.bin");
  });
});

test("a download that starts over keeps which media it is of", () => {
  const staging = join(mkdtempSync(join(tmpdir(), "hoard-media-")), ".hoard", "partial", "job");
  const partial = join(staging, "v.mp4");
  const begin = () => {
    mkdirSync(staging, { recursive: true });
    writeFileSync(partial, "part");
  };
  stageOnly(staging, "one");
  begin();
  clearStaging(staging);
  begin();
  expect(stageOnly(staging, "one")).toBe(false);
  expect(existsSync(partial)).toBe(true);
  removeJobFiles(staging);
  begin();
  expect(stageOnly(staging, "one")).toBe(true);
  rmSync(dirname(dirname(dirname(staging))), { recursive: true, force: true });
});
