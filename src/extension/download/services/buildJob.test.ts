import { expect, test } from "bun:test";

import { COOKIE, PAGE, PENDING } from "../../testing.ts";
import { buildJob, buildPageJob, pageRequest } from "./buildJob.ts";

test("sends the confirmed name and tags with cookies, referer and user agent", () => {
  expect(buildJob(PENDING, { fileName: " q3.pdf ", tags: "work, pdf" }, [COOKIE], "UA")).toEqual({
    url: "https://files.example.com/get/report.pdf",
    fileName: "q3.pdf",
    tags: ["work", "pdf"],
    cookies: [COOKIE],
    userAgent: "UA",
    referer: "https://example.com/",
  });
});

test("leaves out an empty name and a referer that may not be sent", () => {
  const job = buildJob(
    { ...PENDING, url: "http://files.example.com/a" },
    { fileName: "  ", tags: "" },
    [],
    "UA",
  );

  expect("fileName" in job).toBe(false);
  expect("referer" in job).toBe(false);
});

test("refers as the frame the link is in, unless the frame has no address", () => {
  const confirmed = { fileName: "", tags: "" };
  const framed = { ...PENDING, frameUrl: "https://files.example.com/embed?v=1" };
  const blank = { ...PENDING, frameUrl: "about:blank" };

  expect(buildJob(framed, confirmed, [], "UA").referer).toBe("https://files.example.com/");
  expect(buildJob(blank, confirmed, [], "UA").referer).toBe("https://example.com/");
});

test("a page is looked up without its fragment, its own origin as the referer", () => {
  expect(pageRequest(PAGE, [COOKIE], "UA")).toEqual({
    url: "https://www.youtube.com/watch?v=abc",
    referer: "https://www.youtube.com/",
    userAgent: "UA",
    cookies: [COOKIE],
  });
  // A frame refers as the page that embeds it, as the player itself does.
  const frame = {
    ...PAGE,
    url: "https://www.youtube.com/embed/abc",
    pageUrl: "https://blog.example/post?id=1",
    frameUrl: "https://www.youtube.com/embed/abc",
  };
  expect(pageRequest(frame, [], "UA")).toMatchObject({ referer: "https://blog.example/" });
});

test("a page's job carries its engine, and the choices only for yt-dlp", () => {
  const media = { kind: "audio", maxHeight: null } as const;
  expect(
    buildPageJob(
      PAGE,
      { fileName: "Song.m4a", tags: "music" },
      { engine: "ytdlp", media },
      [],
      "UA",
    ),
  ).toEqual({
    url: "https://www.youtube.com/watch?v=abc",
    referer: "https://www.youtube.com/",
    userAgent: "UA",
    cookies: [],
    tags: ["music"],
    engine: "ytdlp",
    media,
    fileName: "Song.m4a",
  });
  const file = buildPageJob(PAGE, { fileName: "", tags: "" }, { engine: "aria2", media }, [], "UA");
  expect(file).toMatchObject({ engine: "aria2" });
  expect(file).not.toHaveProperty("media");
  expect(file).not.toHaveProperty("fileName");
});
