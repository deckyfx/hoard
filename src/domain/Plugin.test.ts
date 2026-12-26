import { describe, expect, test } from "bun:test";
import { Option, Schema } from "effect";

import market from "../../market/plugins.json";
import { MarketFile, matchesHost, PluginMedia, PluginPackage, sharedHost } from "./Plugin.ts";

const PACKAGE = {
  name: "plugin-player",
  version: "1.2.3",
  main: "plugin.js",
  hoard: { api: 1, id: "player", name: "Player", match: ["player.example", "*.player.example"] },
};

const accepts = (change: object, hoard: object = {}) =>
  Option.isSome(
    Schema.decodeUnknownOption(PluginPackage)({
      ...PACKAGE,
      ...change,
      hoard: { ...PACKAGE.hoard, ...hoard },
    }),
  );

const media = (fields: object) =>
  Option.isSome(
    Schema.decodeUnknownOption(PluginMedia)({ url: "https://a.example/v", kind: "hls", ...fields }),
  );

describe("a plugin's package.json", () => {
  test("is taken with its hoard section, whatever else is in it", () => {
    expect(accepts({ scripts: { build: "x" }, description: "Finds videos" })).toBe(true);
  });

  test("is refused for another program, contract or version", () => {
    expect(accepts({ main: "../other.js" })).toBe(false);
    expect(accepts({ version: "latest" })).toBe(false);
    expect(accepts({}, { api: 2 })).toBe(false);
    expect(accepts({}, { id: "../x" })).toBe(false);
    expect(accepts({}, { name: "two\nlines" })).toBe(false);
  });

  test("names its hosts, never everything", () => {
    for (const host of ["player.example", "*.player.example", "a.b-c.example"]) {
      expect(accepts({}, { match: [host] })).toBe(true);
    }
    for (const host of ["*", "*.com", "com", "*player.example", "a.*.example", "https://a.b", ""]) {
      expect(accepts({}, { match: [host] })).toBe(false);
    }
    expect(accepts({}, { match: [] })).toBe(false);
  });
});

describe("which hosts a plugin is for", () => {
  test("a plain name is that host, a wildcard those under it", () => {
    expect(matchesHost(["player.example"], "PLAYER.example")).toBe(true);
    expect(matchesHost(["player.example"], "cdn.player.example")).toBe(false);
    expect(matchesHost(["*.player.example"], "a.b.player.example")).toBe(true);
    expect(matchesHost(["*.player.example"], "player.example")).toBe(false);
    expect(matchesHost(["*.player.example"], "evilplayer.example")).toBe(false);
  });

  test("two plugins for one host are found out, wildcards too", () => {
    expect(sharedHost(["a.example"], ["b.example"])).toBeNull();
    expect(sharedHost(["cdn.a.example"], ["*.a.example"])).toBe("cdn.a.example");
    expect(sharedHost(["*.a.example"], ["*.b.a.example"])).toBe("*.a.example");
    expect(sharedHost(["*.a.example"], ["a.example"])).toBeNull();
  });
});

describe("what a plugin may answer", () => {
  test("a web address, with headers that are not Hoard's or a secret", () => {
    expect(
      media({ headers: { Origin: "https://a.example", Referer: "https://a.example/e/1" } }),
    ).toBe(true);
    expect(media({ title: null })).toBe(true);
    for (const name of ["Cookie", "authorization", "Host", "Proxy-Authorization", "Range", "a b"]) {
      expect(media({ headers: { [name]: "x" } })).toBe(false);
    }
    expect(media({ headers: { Origin: "a\r\nX: y" } })).toBe(false);
    expect(media({ url: "file:///etc/passwd" })).toBe(false);
    expect(media({ kind: "torrent" })).toBe(false);
  });
});

test("the market's file can be read, and names each plugin once", () => {
  const { plugins } = Schema.decodeSync(MarketFile)(market);
  expect(new Set(plugins.map(({ id }) => id)).size).toBe(plugins.length);
});
