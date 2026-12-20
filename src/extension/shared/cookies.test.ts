import { expect, test } from "bun:test";

import { type BrowserCookie, isSameSite, selectCookies } from "./cookies.ts";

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

test("a partition matches its own site only", () => {
  expect(isSameSite("https://www.example.com/a", "https://example.com")).toBe(true);
  expect(isSameSite("https://example.com/a", "https://example.com")).toBe(true);
  expect(isSameSite("https://badexample.com/a", "https://example.com")).toBe(false);
  expect(isSameSite("http://example.com/a", "https://example.com")).toBe(false);
});

test("cookies partitioned for other sites stay in the browser", () => {
  const selected = selectCookies(
    [
      cookie("plain"),
      cookie("here", { partitionKey: { topLevelSite: "https://example.com" } }),
      cookie("elsewhere", { partitionKey: { topLevelSite: "https://tracker.test" } }),
    ],
    "https://www.example.com/page",
  );

  expect(selected.map(({ name }) => name)).toEqual(["plain", "here"]);
});

test("keeps only the fields of the job, and drops values the server refuses", () => {
  const selected = selectCookies(
    [
      cookie("kept", { expirationDate: 2, partitionKey: {} }),
      cookie("broken", { value: "a\nb" }),
      cookie("huge", { value: "x".repeat(9000) }),
    ],
    "https://example.com",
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
