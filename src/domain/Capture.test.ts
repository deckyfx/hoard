import { describe, expect, test } from "bun:test";

import { captureProblem, parseCaptureList, tidyCaptureRules } from "./Capture.ts";
import {
  type BrowserDownload,
  DEFAULT_CAPTURE_RULES as RULES,
  isCaught,
  onSite,
} from "./captureMatch.ts";

const file = (more: Partial<BrowserDownload> = {}): BrowserDownload => ({
  url: "https://files.example/get?id=1",
  pageUrl: "https://example.com/",
  fileName: "film.mkv",
  mimeType: "",
  sizeBytes: 5_000_000,
  ...more,
});

describe("the rules a server starts with", () => {
  test("can be kept as they are", () => {
    expect(captureProblem(RULES)).toBeNull();
    expect(tidyCaptureRules(RULES)).toEqual(RULES);
  });

  test("leave torrents out, which Hoard does not download", () => {
    expect(
      isCaught(RULES, file({ fileName: "a.torrent", mimeType: "application/x-bittorrent" })),
    ).toBe(false);
  });
});

describe("isCaught", () => {
  test("goes by the name's extension, with ? for any character", () => {
    expect(isCaught(RULES, file({ fileName: "FILM.MKV" }))).toBe(true);
    expect(isCaught(RULES, file({ fileName: "backup.7z.001" }))).toBe(true);
    expect(isCaught(RULES, file({ fileName: "photo.jpg", mimeType: "image/jpeg" }))).toBe(false);
    expect(isCaught(RULES, file({ fileName: ".zip" }))).toBe(false);
  });

  test("or by the MIME type", () => {
    const typed = file({ fileName: "download", mimeType: "Application/ZIP; x=1" });
    expect(isCaught(RULES, typed)).toBe(true);
  });

  test("leaves small files, but not those of unknown size", () => {
    const rules = { ...RULES, minimumKB: 100 };
    expect(isCaught(rules, file({ sizeBytes: 100 * 1024 - 1 }))).toBe(false);
    expect(isCaught(rules, file({ sizeBytes: 100 * 1024 }))).toBe(true);
    expect(isCaught(rules, file({ sizeBytes: null }))).toBe(true);
  });

  test("never on the sites named, whether the file or its page is there", () => {
    expect(isCaught(RULES, file({ url: "https://au.windowsupdate.com/x.cab" }))).toBe(false);
    expect(isCaught(RULES, file({ pageUrl: "https://accounts.google.com/x" }))).toBe(false);
  });
});

describe("onSite", () => {
  test("a site takes in what is under it; with *. only that", () => {
    expect(onSite(["youtube.com"], "https://www.youtube.com/watch")).toBe(true);
    expect(onSite(["youtube.com"], "https://youtube.com/")).toBe(true);
    expect(onSite(["youtube.com"], "https://notyoutube.com/")).toBe(false);
    expect(onSite(["*.example.com"], "https://a.example.com/")).toBe(true);
    expect(onSite(["*.example.com"], "https://example.com/")).toBe(false);
    expect(onSite(["example.com"], "")).toBe(false);
  });
});

describe("typed lists", () => {
  test("are tidied: any separator, any case, no dots, whole addresses cut to their site", () => {
    expect(parseCaptureList("fileTypes", "ZIP, .rar\n*.7z  zip")).toEqual(["zip", "rar", "7z"]);
    expect(parseCaptureList("neverSites", "https://Example.com:8080/a?b=1 *.a.test")).toEqual([
      "example.com",
      "*.a.test",
    ]);
  });

  test("say what is wrong", () => {
    expect(captureProblem({ ...RULES, mimeTypes: ["zip"] })).toEqual({
      field: "mimeTypes",
      reason: '"zip" is not a MIME type, such as application/zip',
    });
    expect(captureProblem({ ...RULES, neverSites: ["exa mple"] })?.field).toBe("neverSites");
    expect(captureProblem({ ...RULES, minimumKB: 1.5 })?.field).toBe("minimumKB");
  });
});
