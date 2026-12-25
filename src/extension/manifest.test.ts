import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import manifest from "./manifest.json";

/** Paths of every icon the manifest names. */
const iconPaths = (): ReadonlyArray<string> => [
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
];

/** A source file of the extension, as text. */
const source = (path: string): Promise<string> => Bun.file(join(import.meta.dir, path)).text();

describe("manifest", () => {
  test("names icons that exist", () => {
    expect(iconPaths().length).toBeGreaterThan(0);
    for (const path of iconPaths()) expect(existsSync(join(import.meta.dir, path))).toBe(true);
  });

  test("the toolbar button opens the popup, which the build ships", async () => {
    expect(manifest.action.default_popup).toBe("popup/index.html");
    const page = await source(manifest.action.default_popup);
    expect(page).toContain('src="./main.js"');
    expect(existsSync(join(import.meta.dir, "popup/main.ts"))).toBe(true);
    const build = await source("build.ts");
    expect(build).toContain('"popup/index.html"');
    expect(build).toContain('"popup/main.ts"');
  });

  test("the service worker leaves the toolbar button to the popup", async () => {
    // With a popup set, Chrome never fires `action.onClicked`; a listener
    // there would be the old toolbar window, dead and misleading.
    expect(await source("background/index.ts")).not.toContain("action.onClicked");
  });

  test("asks for no access that warns: the popup reads its tab through activeTab", () => {
    expect(manifest.permissions).toEqual([
      "activeTab",
      "contextMenus",
      "cookies",
      "scripting",
      "storage",
      "webRequest",
    ]);
    // Sites are optional, asked for only when "Send cookies" or an automatic
    // feature is turned on; without them `webRequest` sees nothing and adds no warning. It
    // can't be optional itself: Chrome delivers no events to a running extension
    // that is granted it later.
    expect(manifest).not.toHaveProperty("host_permissions");
    // Warnings of their own: asked for with "Capture downloads" and "Notify when finished".
    expect(manifest.optional_permissions).toEqual(["downloads", "notifications"]);
  });

  test("the service worker offers both menu items, neither behind the pause switch", async () => {
    const worker = await source("background/index.ts");
    expect(worker).toContain('title: "Download with Hoard"');
    expect(worker).toContain('title: "Send page to Hoard"');
    expect(worker).toContain('contexts: ["page", "frame"]');
    // Sent by hand, never paused.
    expect(worker).not.toContain("PAUSED_KEY");
  });

  test("every page is titled in its shell as it starts", async () => {
    expect(await source("options/index.html")).toContain("<title>Hoard Extension Settings</title>");
    expect(await source("download/index.html")).toContain("<title>Download with Hoard</title>");
    expect(await source("popup/index.html")).toContain("<title>Hoard</title>");
  });
});
