import { expect, test } from "bun:test";

import { siteTag, suggestTags } from "./suggestTags.ts";

const job = (url: string, ...tags: ReadonlyArray<string>) => ({ url, tags });

test("a site's name is a tag; an address without one is not", () => {
  expect(siteTag("https://www.youtube.com/watch?v=1")).toBe("youtube");
  expect(siteTag("https://music.youtube.com/")).toBe("youtube");
  expect(siteTag("https://www.bbc.co.uk/x")).toBe("bbc");
  expect(siteTag("http://192.168.1.4:8080/f")).toBeNull();
  expect(siteTag("http://[::1]/f")).toBeNull();
  expect(siteTag("http://nas/f")).toBeNull();
});

test("the site's own tags come first, then the page's and the site's name, then the most used", () => {
  const jobs = [
    job("https://www.youtube.com/a", "live"),
    job("https://youtube.com/b", "live", "Music"),
    job("https://files.example/c", "iso"),
    job("https://files.example/d", "iso", "linux"),
  ];
  expect(suggestTags("https://youtube.com/watch?v=1", ["music"], jobs)).toEqual([
    "live",
    "Music",
    "youtube",
    "iso",
    "linux",
  ]);
  expect(suggestTags("https://files.example/x", [], [])).toEqual(["files"]);
});

test("at most 8, and none the form could not type", () => {
  const many = Array.from({ length: 12 }, (_, n) => `t${n}`);
  expect(
    suggestTags("https://a.example/x", ["a,b"], [job("https://a.example/y", ...many)]),
  ).toEqual(many.slice(0, 8));
});

test("spellings that differ by case count as one tag", () => {
  const others = Array.from({ length: 8 }, (_, n) => `t${n}`);
  const jobs = [
    job("https://b.example/1", ...others),
    job("https://b.example/2", ...others),
    job("https://b.example/3", "Music"),
    job("https://b.example/4", "music", "MUSIC"),
    job("https://b.example/5", "MUSIC"),
  ];
  expect(suggestTags("http://nas/f", [], jobs)[0]).toBe("Music");
});
