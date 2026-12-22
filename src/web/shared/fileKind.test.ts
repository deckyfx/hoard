import { describe, expect, test } from "bun:test";

import { fileKind, KIND_LOOK } from "./fileKind.ts";

describe("fileKind", () => {
  test("knows a file by its last extension, in any case", () => {
    for (const [name, kind] of [
      ["release.zip", "archive"],
      ["backup.tar.gz", "archive"],
      ["movie.MKV", "video"],
      ["song.mp3", "audio"],
      ["scan.pdf", "document"],
      ["photo.png", "image"],
      ["setup.exe", "program"],
      ["ubuntu-24.04.iso", "disc"],
      ["tool.deb", "package"],
    ] as const) {
      expect(fileKind(name)).toBe(kind);
    }
  });

  test("anything else, or no extension, is a plain file", () => {
    for (const name of ["README", ".bashrc", "trailing.", "data.xyz"]) {
      expect(fileKind(name)).toBe("other");
    }
  });

  test("every kind has its own icon", () => {
    const icons = Object.values(KIND_LOOK).map((look) => look.icon);
    expect(new Set(icons).size).toBe(icons.length);
  });
});
