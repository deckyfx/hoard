import { expect, test } from "bun:test";

import { withoutMediaExtension } from "./mediaName.ts";

test("only a media file's extension is taken off", () => {
  for (const ext of ["mp4", "WMV", "mpg", "mpeg", "aiff", "m4a"]) {
    expect(withoutMediaExtension(`clip.${ext}`)).toBe("clip");
  }
  expect(withoutMediaExtension("release.v1")).toBe("release.v1");
  expect(withoutMediaExtension(".mp4")).toBe(".mp4");
});
