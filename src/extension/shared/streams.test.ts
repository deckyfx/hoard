import { describe, expect, test } from "bun:test";

import {
  addFound,
  badgeText,
  classify,
  type FoundStream,
  MAX_FOUND,
  movedTo,
  offer,
  pageOf,
  subtitleFileName,
  subtitleFormat,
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
    const embedded = { ...one, frameId: 7 };
    expect(addFound([one], embedded)).toEqual([one, embedded]);
    // Two frames asked for it, but it is one address to offer.
    expect(offer([one, embedded])).toEqual({ streams: [one], others: [], subtitles: [] });
    const full = Array.from({ length: MAX_FOUND }, (_, i) => found(`https://a.test/${i}.m3u8`));
    expect(addFound(full, one)).toBe(full);
  });
});

describe("another video in the same tab", () => {
  test("a page is its address, without the position in the video", () => {
    const page = pageOf("https://a.test/watch?v=1&t=20#comments");
    expect(page).toBe("https://a.test/watch?v=1");
    expect(pageOf("https://a.test/watch?v=2")).not.toBe(page);
    expect(pageOf("https://a.test/#/film/2")).not.toBe(pageOf("https://a.test/#/film/1"));
    expect(pageOf("")).toBe("");
  });

  test("drops what the last one loaded, but not what the new one just asked for", () => {
    const old = { ...found("https://a.test/1.m3u8"), page: "one", at: 1000 };
    const early = { ...found("https://a.test/2.m3u8"), page: "one", at: 9000 };
    expect(movedTo([old, early], "two", 10_000)).toEqual([{ ...early, page: "two" }]);
    const same = [old, early];
    expect(movedTo(same, "one", 60_000)).toBe(same);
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
    // The same path on several hosts is no track in pieces.
    const hosts = ["en", "fr", "de"].map((host, i) => found(`https://${host}.a.test/s/${i}.vtt`));
    expect(offer(hosts).subtitles).toEqual(hosts);
    // One path with a language each: whole ones, not pieces.
    const languages = ["en", "fr", "de"].map((lang) => ({
      ...english,
      url: `https://a.test/caption?lang=${lang}`,
    }));
    expect(offer(languages).subtitles.map(({ url }) => url)).toEqual(
      languages.map(({ url }) => url),
    );
    // Subtitles alone are nothing to download a video from.
    expect(badgeText([english])).toBe("");
  });
});

describe("subtitleFormat", () => {
  test("goes by the path, then by the content type", () => {
    expect(subtitleFormat("https://a.test/s/en.ASS", "text/plain")).toBe("ass");
    expect(subtitleFormat("https://a.test/caption?lang=en", "application/x-subrip")).toBe("srt");
    expect(subtitleFormat("https://a.test/caption?lang=en", "text/vtt")).toBe("vtt");
  });
});

describe("subtitleFileName", () => {
  const named = (video: string, url: string, type?: string) =>
    subtitleFileName(video, { url, format: subtitleFormat(url, type) });

  test("follows its video, so players find it", () => {
    expect(named("A film", "https://a.test/s/en.vtt?x=1")).toBe("A film.en.vtt");
    expect(named("A film.mp4", "https://a.test/s/en.vtt")).toBe("A film.en.vtt");
    expect(named("A film", "https://a.test/s/pt%2FBR.SRT")).toBe("A film.pt_BR.srt");
    expect(named(" ", "https://a.test/text")).toBe("Video.text.vtt");
  });

  test("says the language only the query names, and the format only the answer named", () => {
    expect(named("A film", "https://a.test/caption?lang=pt-BR", "application/x-subrip")).toBe(
      "A film.caption.pt-BR.srt",
    );
    expect(named("A film", "https://a.test/caption?lang=/etc/x")).toBe("A film.caption.vtt");
  });

  test("leaves room for the ending", () => {
    expect(named("x".repeat(255), "https://a.test/en.vtt").length).toBeLessThan(230);
  });
});
