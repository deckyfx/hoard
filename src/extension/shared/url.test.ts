import { describe, expect, test } from "bun:test";

import {
  isInsecureRemote,
  normalizeServer,
  originPattern,
  parseTags,
  pickTarget,
  referrerFor,
  suggestFileName,
} from "./url.ts";

describe("referrerFor", () => {
  const page = "https://user:pw@site.example/a/b?c=1#d";

  test("sends the full page to its own origin, without credentials or fragment", () => {
    expect(referrerFor(page, "https://site.example/file.zip")).toBe("https://site.example/a/b?c=1");
  });

  test("sends only the origin elsewhere", () => {
    expect(referrerFor(page, "https://cdn.example/file.zip")).toBe("https://site.example/");
    expect(referrerFor("http://site.example/x", "https://site.example/y")).toBe(
      "http://site.example/",
    );
  });

  test("sends nothing from https to plain http", () => {
    expect(referrerFor(page, "http://site.example/file.zip")).toBeUndefined();
  });

  test("treats this machine as safe to reach over http", () => {
    expect(referrerFor(page, "http://127.0.0.1:8080/x")).toBe("https://site.example/");
  });

  test("sends nothing from a page without a web address", () => {
    expect(referrerFor("file:///home/x.html", "https://a.example/f")).toBeUndefined();
    expect(referrerFor("about:blank", "https://a.example/f")).toBeUndefined();
    expect(referrerFor("", "https://a.example/f")).toBeUndefined();
  });

  test("cuts an oversized referrer to its origin", () => {
    const long = `https://site.example/${"a".repeat(5000)}`;
    expect(referrerFor(long, "https://site.example/f")).toBe("https://site.example/");
  });
});

describe("server addresses", () => {
  test("warns only about plain http to another machine", () => {
    expect(isInsecureRemote("http://hoard.example")).toBe(true);
    expect(isInsecureRemote("http://192.168.1.9:3000")).toBe(true);
    expect(isInsecureRemote("https://hoard.example")).toBe(false);
    expect(isInsecureRemote("http://localhost:3000")).toBe(false);
    expect(isInsecureRemote("http://127.0.0.1:3000")).toBe(false);
    expect(isInsecureRemote("http://[::1]:3000")).toBe(false);
    expect(isInsecureRemote("not a url")).toBe(false);
  });

  test("asks for the host without its port or path", () => {
    expect(originPattern("http://hoard.example:3000/base")).toBe("http://hoard.example/*");
    expect(originPattern("ftp://hoard.example")).toBeNull();
    expect(originPattern("hoard.example")).toBeNull();
  });

  test("drops trailing slashes", () => {
    expect(normalizeServer("  https://hoard.example/// ")).toBe("https://hoard.example");
  });
});

describe("suggestFileName", () => {
  test("uses a path segment that looks like a file", () => {
    expect(suggestFileName("https://a.example/x/My%20File.tar.gz?t=1")).toBe("My File.tar.gz");
  });

  test("leaves the name to the server for pages, scripts and bare paths", () => {
    expect(suggestFileName("https://a.example/download.php?id=5")).toBe("");
    expect(suggestFileName("https://a.example/get/12345")).toBe("");
    expect(suggestFileName("https://a.example/")).toBe("");
    expect(suggestFileName("blob:https://a.example/abc")).toBe("");
  });

  test("never yields a path", () => {
    expect(suggestFileName("https://a.example/..%2F..%2Fetc.conf")).toBe(".._.._etc.conf");
    expect(suggestFileName("https://a.example/bad%0Aname.zip")).toBe("badname.zip");
    expect(suggestFileName("https://a.example/100%.zip")).toBe("100%.zip");
  });
});

describe("pickTarget", () => {
  const file = "https://a.example/full.jpg";
  const thumb = "https://a.example/thumb.jpg";

  test("prefers a link to a file, else the media itself", () => {
    expect(pickTarget(file, thumb)).toBe(file);
    expect(pickTarget("https://a.example/post/1", thumb)).toBe(thumb);
    expect(pickTarget("https://a.example/post/1", "data:image/png;base64,AA")).toBe(
      "https://a.example/post/1",
    );
    expect(pickTarget(undefined, thumb)).toBe(thumb);
    expect(pickTarget(file, undefined)).toBe(file);
    expect(pickTarget(undefined, undefined)).toBeUndefined();
  });
});

test("parseTags drops blanks and repeats", () => {
  expect(parseTags(" work, , books,work ,\u0001x")).toEqual(["work", "books", "x"]);
  expect(parseTags("")).toEqual([]);
});
