import { expect, test } from "bun:test";

import { handoffFrom } from "./handoff.ts";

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
