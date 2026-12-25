import { describe, expect, test } from "bun:test";

import {
  addFound,
  badgeText,
  classify,
  type FoundStream,
  MAX_FOUND,
  offer,
  subtitleFileName,
} from "./streams.ts";

const found = (url: string, more: Partial<FoundStream> = {}): FoundStream => ({
  url,
  kind: classify(url, undefined) ?? "hls",
  frameId: 0,
  origin: "https://a.test",
  ...more,
});

describe("classify", () => {
  test("goes by the path, not by the query", () => {
    expect(classify("https://a.test/v/master.m3u8?token=1", undefined)).toBe("hls");
    expect(classify("https://a.test/v/stream.MPD", undefined)).toBe("dash");
    expect(classify("https://a.test/s/en.vtt", undefined)).toBe("subtitle");
    expect(classify("https://a.test/index.html?x=.m3u8", "text/html")).toBeNull();
  });

  test("falls back to the content type", () => {
    const type = "Application/VND.apple.mpegURL; charset=utf-8";
    expect(classify("https://a.test/play?id=1", type)).toBe("hls");
    expect(classify("https://a.test/play?id=1", "application/dash+xml")).toBe("dash");
  });

  test("ignores segments, preview pictures and addresses the server can't fetch", () => {
    expect(classify("https://a.test/v/seg1.m4s", "video/iso.segment")).toBeNull();
    expect(classify("https://a.test/v/seg1.ts", "video/mp2t")).toBeNull();
    expect(classify("https://a.test/v/thumbnails.vtt", "text/vtt")).toBeNull();
    expect(classify("blob:https://a.test/x.m3u8", undefined)).toBeNull();
    expect(classify(`https://a.test/${"x".repeat(9000)}.m3u8`, undefined)).toBeNull();
  });
});

describe("addFound", () => {
  test("keeps each address once, up to the limit", () => {
    const one = found("https://a.test/a.m3u8");
    expect(addFound([one], one)).toEqual([one]);
    const full = Array.from({ length: MAX_FOUND }, (_, i) => found(`https://a.test/${i}.m3u8`));
    expect(addFound(full, one)).toBe(full);
  });
});

describe("offer", () => {
  test("offers what a player started from, and keeps its qualities apart", () => {
    const master = found("https://cdn.test/v/master.m3u8");
    const quality = found("https://cdn.test/v/1080/index.m3u8");
    const other = found("https://cdn.test/w/master.m3u8", { frameId: 7 });
    const offered = offer([master, quality, other]);
    expect(offered.streams).toEqual([master, other]);
    expect(offered.others).toEqual([quality]);
    expect(badgeText([master, quality, other])).toBe("2");
  });

  test("offers whole subtitles, not the numbered pieces of a stream", () => {
    const english = found("https://a.test/s/en.vtt");
    const pieces = [1, 2, 3].map((i) => found(`https://a.test/s/seg-${i}.vtt`));
    expect(offer([english, ...pieces]).subtitles).toEqual([english]);
    // Subtitles alone are nothing to download a video from.
    expect(badgeText([english])).toBe("");
  });
});

describe("subtitleFileName", () => {
  test("goes beside the video, with its own name kept", () => {
    expect(subtitleFileName("A film", "https://a.test/s/en.vtt?x=1")).toBe("A film.en.vtt");
    expect(subtitleFileName("A film", "https://a.test/s/pt%2FBR.SRT")).toBe("A film.pt_BR.srt");
    expect(subtitleFileName(" ", "https://a.test/text")).toBe("Video.text.vtt");
  });

  test("leaves room for the counter in a long name", () => {
    expect(subtitleFileName("x".repeat(255), "https://a.test/en.vtt").length).toBeLessThan(230);
  });
});
