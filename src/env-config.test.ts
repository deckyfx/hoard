import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { envConfig } from "./env-config.ts";

/** The variables these tests change, as they were. */
const saved = { ARIA2C_PATH: Bun.env["ARIA2C_PATH"], TOOLS_IMAGE_DIR: Bun.env["TOOLS_IMAGE_DIR"] };
const folders: Array<string> = [];

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete Bun.env[name];
    else Bun.env[name] = value;
  }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A tools folder as the image lays it out, with or without its aria2c. */
const toolsFolder = (withAria2c: boolean): string => {
  const folder = mkdtempSync(join(tmpdir(), "hoard-tools-"));
  folders.push(folder);
  if (withAria2c) {
    mkdirSync(join(folder, "aria2"));
    writeFileSync(join(folder, "aria2", "aria2c"), "");
  }
  return folder;
};

describe("ARIA2C", () => {
  test("is the operator's path when ARIA2C_PATH is set, whatever the image has", () => {
    Bun.env["TOOLS_IMAGE_DIR"] = toolsFolder(true);
    Bun.env["ARIA2C_PATH"] = "/opt/mine/aria2c";
    expect(envConfig.ARIA2C).toEqual({ path: "/opt/mine/aria2c", source: "env" });
  });

  test("is the image's copy, by its fixed path, when the variable is unset", () => {
    const folder = toolsFolder(true);
    Bun.env["TOOLS_IMAGE_DIR"] = folder;
    delete Bun.env["ARIA2C_PATH"];
    expect(envConfig.ARIA2C).toEqual({ path: join(folder, "aria2", "aria2c"), source: "image" });
  });

  test("falls back to the PATH outside the image, and does not call that the image's", () => {
    Bun.env["TOOLS_IMAGE_DIR"] = toolsFolder(false);
    delete Bun.env["ARIA2C_PATH"];
    expect(envConfig.ARIA2C).toEqual({ path: "aria2c", source: "path" });
    expect(envConfig.ARIA2C_PATH).toBe("aria2c");
  });
});
