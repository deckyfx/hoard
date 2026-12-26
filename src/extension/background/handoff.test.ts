import { expect, test } from "bun:test";

import { handoffFrom, pageHandoffFrom } from "./handoff.ts";

test("remembers the target, the page, the frame and the cookie store", () => {
  expect(
    handoffFrom(
      {
        linkUrl: "https://a.example/f.zip",
        pageUrl: "https://a.example/page",
        frameUrl: "https://player.example/embed",
      },
      "1",
      { topLevelSite: "https://a.example", hasCrossSiteAncestor: false },
    ),
  ).toEqual({
    url: "https://a.example/f.zip",
    pageUrl: "https://a.example/page",
    frameUrl: "https://player.example/embed",
    storeId: "1",
    partitionKey: { topLevelSite: "https://a.example", hasCrossSiteAncestor: false },
  });
});

test("is nothing without a link or media", () => {
  expect(handoffFrom({ pageUrl: "https://a.example" }, null, null)).toBeNull();
});

test("a page is sent as itself, a frame as the frame, with the page that holds it", () => {
  expect(pageHandoffFrom({ pageUrl: "https://www.youtube.com/watch?v=1" }, "0", null)).toEqual({
    kind: "page",
    url: "https://www.youtube.com/watch?v=1",
    pageUrl: "https://www.youtube.com/watch?v=1",
    frameUrl: null,
    storeId: "0",
    partitionKey: null,
  });
  expect(
    pageHandoffFrom(
      { pageUrl: "https://blog.example/post", frameUrl: "https://www.youtube.com/embed/1" },
      "0",
      null,
    ),
  ).toMatchObject({
    url: "https://www.youtube.com/embed/1",
    pageUrl: "https://blog.example/post",
    frameUrl: "https://www.youtube.com/embed/1",
  });
  expect(pageHandoffFrom({}, null, null)).toBeNull();
  // What the page holds goes along, for a player in it.
  const page = {
    title: "A page",
    frames: [{ url: "https://player.example/e/1", partitionKey: null }],
  };
  expect(pageHandoffFrom({ pageUrl: "https://a.example/" }, null, null, page)).toMatchObject(page);
});
