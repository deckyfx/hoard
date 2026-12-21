import { expect, test } from "bun:test";

import { type BrowserCookie, selectCookies } from "./cookies.ts";

const cookie = (name: string, extra: Partial<BrowserCookie> = {}): BrowserCookie => ({
  domain: "files.example.com",
  path: "/",
  name,
  value: "v",
  secure: true,
  httpOnly: false,
  hostOnly: true,
  ...extra,
});

const here = { topLevelSite: "https://example.com", hasCrossSiteAncestor: false };

test("sends the cookies of the clicked frame's partition, and no other partition's", () => {
  const cookies = [
    cookie("plain"),
    cookie("none", { partitionKey: {} }),
    cookie("here", { partitionKey: here }),
    cookie("older", { partitionKey: { topLevelSite: "https://example.com" } }),
    cookie("embedded", {
      partitionKey: { topLevelSite: "https://example.com", hasCrossSiteAncestor: true },
    }),
    cookie("elsewhere", { partitionKey: { topLevelSite: "https://tracker.test" } }),
  ];
  const names = (partition: Parameters<typeof selectCookies>[1]) =>
    selectCookies(cookies, partition).map(({ name }) => name);

  expect(names(here)).toEqual(["plain", "none", "here", "older"]);
  expect(names({ ...here, hasCrossSiteAncestor: true })).toEqual(["plain", "none", "embedded"]);
});

test("sends no partitioned cookie when Chrome could not name the partition", () => {
  const selected = selectCookies([cookie("plain"), cookie("here", { partitionKey: here })], null);

  expect(selected.map(({ name }) => name)).toEqual(["plain"]);
});

test("keeps only the fields of the job, and drops values the server refuses", () => {
  const selected = selectCookies(
    [
      cookie("kept", { expirationDate: 2, partitionKey: {} }),
      cookie("broken", { value: "a\nb" }),
      cookie("huge", { value: "x".repeat(9000) }),
    ],
    null,
  );

  expect(selected).toEqual([
    {
      domain: "files.example.com",
      path: "/",
      name: "kept",
      value: "v",
      secure: true,
      httpOnly: false,
      hostOnly: true,
      expirationDate: 2,
    },
  ]);
});
