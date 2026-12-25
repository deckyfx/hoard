import { describe, expect, test } from "bun:test";

import { DEFAULT_CAPTURE_RULES as RULES } from "../../domain/captureMatch.ts";
import type { FoundStream } from "./streams.ts";
import { type PressedVideo, videoTarget } from "./videoTarget.ts";

const video = (more: Partial<PressedVideo> = {}): PressedVideo => ({
  src: "blob:https://films.example/1",
  frameId: 0,
  frameUrl: "https://films.example/watch/1",
  pageUrl: "https://films.example/watch/1",
  ...more,
});

const stream = (url: string, frameId = 0): FoundStream => ({
  url,
  kind: "hls",
  frameId,
  origin: "https://films.example",
});

describe("videoTarget", () => {
  test("looks a video site's page up, and a player embedded from one by its own address", () => {
    const pageUrl = "https://www.youtube.com/watch?v=abc";
    expect(videoTarget(video({ frameUrl: pageUrl, pageUrl }), RULES, [])).toEqual({
      kind: "page",
      url: pageUrl,
    });
    const frameUrl = "https://www.youtube-nocookie.com/embed/abc";
    expect(videoTarget(video({ frameId: 4, frameUrl }), RULES, [])).toEqual({
      kind: "page",
      url: frameUrl,
    });
  });

  test("elsewhere takes the video's own file before any stream", () => {
    const src = "https://films.example/film.mp4";
    const found = [stream("https://cdn.example/a.m3u8")];
    expect(videoTarget(video({ src }), RULES, found)).toEqual({ kind: "link", url: src });
  });

  test("then the newest stream of its frame, else of the tab, else the page", () => {
    const own = stream("https://cdn.example/own.m3u8", 4);
    const other = stream("https://ads.example/ad.m3u8");
    expect(videoTarget(video({ frameId: 4 }), RULES, [own, other])).toEqual({
      kind: "stream",
      stream: own,
    });
    // The same address in two frames: the one whose frame was pressed, with its cookies.
    const twin = stream(own.url);
    expect(videoTarget(video({ frameId: 4 }), RULES, [twin, own])).toEqual({
      kind: "stream",
      stream: own,
    });
    expect(videoTarget(video({ frameId: 9 }), RULES, [own, other])).toEqual({
      kind: "stream",
      stream: other,
    });
    expect(videoTarget(video(), RULES, [])).toEqual({
      kind: "page",
      url: "https://films.example/watch/1",
    });
  });
});
