import { afterEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { prepareStaging, publishStaged, stagingDirectory } from "./partialFiles.ts";

const directory = mkdtempSync(join(tmpdir(), "hoard-publish-"));
const staging = stagingDirectory(directory, "job-1");

afterEach(() => {
  chmodSync(dirname(staging), 0o700);
  rmSync(directory, { recursive: true, force: true });
});

test("a published file stays published when its staging folder cannot be removed", () => {
  prepareStaging(staging);
  writeFileSync(join(staging, "a.bin"), "data");
  // The folder can be read and emptied, but not removed from its parent.
  chmodSync(dirname(staging), 0o500);
  const warn = spyOn(console, "warn").mockImplementation(() => {});

  expect(publishStaged(staging, directory)).toEqual({ fileName: "a.bin", sizeBytes: 4 });
  expect(existsSync(join(directory, "a.bin"))).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
