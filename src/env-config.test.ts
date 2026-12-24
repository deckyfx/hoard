import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** A tools folder as the image lays it out: no aria2c, a runnable one, or one that cannot run. */
const toolsFolder = (aria2c: "none" | "runnable" | "not runnable"): string => {
  const folder = mkdtempSync(join(tmpdir(), "hoard-tools-"));
  folders.push(folder);
  if (aria2c !== "none") {
    mkdirSync(join(folder, "aria2"));
    writeFileSync(join(folder, "aria2", "aria2c"), "");
    chmodSync(join(folder, "aria2", "aria2c"), aria2c === "runnable" ? 0o755 : 0o644);
  }
  return folder;
};

describe("ARIA2C", () => {
  test("is the operator's path when ARIA2C_PATH is set, whatever the image has", () => {
    Bun.env["TOOLS_IMAGE_DIR"] = toolsFolder("runnable");
    Bun.env["ARIA2C_PATH"] = "/opt/mine/aria2c";
    expect(envConfig.ARIA2C).toEqual({ path: "/opt/mine/aria2c", source: "env" });
  });

  test("is the image's copy, by its fixed path, when the variable is unset", () => {
    const folder = toolsFolder("runnable");
    Bun.env["TOOLS_IMAGE_DIR"] = folder;
    delete Bun.env["ARIA2C_PATH"];
    expect(envConfig.ARIA2C).toEqual({ path: join(folder, "aria2", "aria2c"), source: "image" });
  });

  test("falls back to the PATH outside the image, and does not call that the image's", () => {
    Bun.env["TOOLS_IMAGE_DIR"] = toolsFolder("none");
    delete Bun.env["ARIA2C_PATH"];
    expect(envConfig.ARIA2C).toEqual({ path: "aria2c", source: "path" });
    expect(envConfig.ARIA2C_PATH).toBe("aria2c");
  });

  test("falls back to the PATH when the image's entry is there but cannot run", () => {
    Bun.env["TOOLS_IMAGE_DIR"] = toolsFolder("not runnable");
    delete Bun.env["ARIA2C_PATH"];
    expect(envConfig.ARIA2C).toEqual({ path: "aria2c", source: "path" });
  });

  test("falls back to the PATH when the image's entry is a folder", () => {
    const folder = toolsFolder("none");
    mkdirSync(join(folder, "aria2", "aria2c"), { recursive: true });
    Bun.env["TOOLS_IMAGE_DIR"] = folder;
    delete Bun.env["ARIA2C_PATH"];
    expect(envConfig.ARIA2C).toEqual({ path: "aria2c", source: "path" });
  });
});
