import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { prepareStaging, publishStaged, stagingDirectory } from "./partialFiles.ts";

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

    expect(publishStaged(staging, directory)).toEqual({ fileName: "a.bin", sizeBytes: 4 });
    expect(existsSync(join(directory, "a.bin"))).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
