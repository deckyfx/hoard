import { describe, expect, test } from "bun:test";

import { TEST_FILE, TEST_PAGE } from "../server/jobs/testKit.testing.ts";
import {
  containerOf,
  defaultHeight,
  downloadLabel,
  hasTag,
  mediaOf,
  NO_CHOICES,
  suggestedNameOf,
  toggleTag,
} from "./takeModel.ts";

const URL_OF_PAGE = "https://www.youtube.com/watch?v=abc";

describe("what to take: the offer", () => {
  test("the tallest MP4 height first, else the tallest, else the best", () => {
    expect(defaultHeight(TEST_PAGE)).toBe(1080);
    expect(defaultHeight({ ...TEST_PAGE, heights: [2160, 1440] })).toBe(2160);
    expect(defaultHeight({ ...TEST_PAGE, heights: [] })).toBeNull();
  });

  test("the button says what is saved, in plainer words when the page does not say", () => {
    expect(downloadLabel({ kind: "video", maxHeight: 1080 }, TEST_PAGE)).toBe("Download 1080p MP4");
    // Subtitles at 1080p or below are remuxed to MP4, whatever the formats.
    expect(
      downloadLabel(
        { kind: "video", maxHeight: 720, subtitles: [{ lang: "en", auto: false }] },
        { ...TEST_PAGE, qualities: [] },
      ),
    ).toBe("Download 720p MP4");
    expect(downloadLabel({ kind: "video", maxHeight: 2160 }, TEST_PAGE)).toBe("Download 2160p MKV");
    expect(downloadLabel({ kind: "video", maxHeight: null }, { ...TEST_PAGE, qualities: [] })).toBe(
      "Download video",
    );
    expect(downloadLabel({ kind: "audio", maxHeight: null }, TEST_PAGE)).toBe("Download M4A");
    expect(downloadLabel({ kind: "audio", maxHeight: null }, { ...TEST_PAGE, audio: null })).toBe(
      "Download audio",
    );
    expect(suggestedNameOf(TEST_PAGE)).toBe("A concert");
    expect(suggestedNameOf(TEST_FILE)).toBe("file.bin");
    expect(downloadLabel({ kind: "video", maxHeight: null }, TEST_FILE)).toBe("Start download");
  });
});

describe("what to take: the choices", () => {
  test("what the page does not offer is dropped", () => {
    expect(
      mediaOf(
        { ...NO_CHOICES, height: 360, subtitles: [{ lang: "fr", auto: false }] },
        TEST_PAGE,
        URL_OF_PAGE,
      ),
    ).toEqual({ kind: "video", maxHeight: 1080 });
    expect(
      mediaOf({ ...NO_CHOICES, kind: "audio" }, { ...TEST_PAGE, hasAudio: false }, URL_OF_PAGE),
    ).toEqual({ kind: "video", maxHeight: 1080 });
    expect(mediaOf(NO_CHOICES, TEST_PAGE, "https://music.youtube.com/watch?v=1").kind).toBe(
      "audio",
    );
  });

  test("subtitles save as MP4 up to 1080p and as MKV above", () => {
    const subtitles = [{ lang: "en", auto: false }];
    expect(containerOf({ kind: "video", maxHeight: 1080, subtitles }, TEST_PAGE)).toBe("mp4");
    expect(containerOf({ kind: "video", maxHeight: 2160, subtitles }, TEST_PAGE)).toBe("mkv");
    expect(containerOf({ kind: "video", maxHeight: null, subtitles }, TEST_PAGE)).toBe("mkv");
  });

  test("a suggested tag is added to what was typed, and taken away again", () => {
    expect(toggleTag("", "music")).toBe("music");
    expect(toggleTag("linux, ", "music")).toBe("linux, music");
    expect(hasTag("Linux, Music", "music")).toBe(true);
    expect(toggleTag("Linux, Music", "music")).toBe("Linux");
  });
});
