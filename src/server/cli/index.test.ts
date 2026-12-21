import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { storageLayer } from "../db/index.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { runKeyCommand } from "./index.ts";

let directory: string;
let stdout: Mock<typeof console.log>;
let stderr: Mock<typeof console.error>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hoard-cli-"));
  stdout = spyOn(console, "log").mockImplementation(() => {});
  stderr = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  stdout.mockRestore();
  stderr.mockRestore();
  // A failing command must not fail the test run.
  process.exitCode = 0;
  rmSync(directory, { recursive: true, force: true });
});

/** This test's database file. */
const databasePath = () => join(directory, "hoard.db");

/** Storage on this test's database. */
const storage = () => storageLayer(databasePath());

/** Runs one command and returns what it printed. */
const key = async (...args: ReadonlyArray<string>) => {
  stdout.mockClear();
  stderr.mockClear();
  process.exitCode = 0;
  await Effect.runPromise(
    runKeyCommand(args, databasePath()).pipe(Effect.provide(storage(), { local: true })),
  );
  return {
    out: stdout.mock.calls.join("\n"),
    err: stderr.mock.calls.join("\n"),
    code: process.exitCode,
  };
};

describe("hoard key", () => {
  test("create prints a working secret once, alone on stdout", async () => {
    const created = await key("create", "chrome", "--scope", "jobs:add", "--scope=jobs:read");
    expect(created.code).toBe(0);
    expect(created.out).toMatch(/^hk_[A-Za-z0-9_-]{43}$/);
    expect(created.err).not.toContain(created.out);

    const info = await Effect.runPromise(
      ApiKeys.use((keys) => keys.authenticate(created.out)).pipe(
        Effect.provide(storage(), { local: true }),
      ),
    );
    expect(info.scopes).toEqual(["jobs:add", "jobs:read"]);

    const listed = await key("list");
    expect(listed.out).toContain("chrome");
    expect(listed.out).not.toContain("hk_");
  });

  test("every command names the database it used, off stdout", async () => {
    for (const args of [["create", "chrome", "--scope", "admin"], ["list"], ["revoke", "chrome"]]) {
      const result = await key(...args);
      expect(result.err).toContain(`Database: ${databasePath()}`);
      expect(result.out).not.toContain(databasePath());
    }
  });

  test("revoke ends a key and reports a missing one", async () => {
    await key("create", "chrome", "--scope", "admin");
    expect(await key("revoke", "chrome")).toMatchObject({ code: 0 });
    expect((await key("list")).out).not.toMatch(/ -$/m);

    const again = await key("revoke", "chrome");
    expect(again.code).toBe(1);
    expect(again.err).toContain("No active key");
  });

  test("create refuses a name in use", async () => {
    await key("create", "chrome", "--scope", "admin");
    const again = await key("create", "chrome", "--scope", "admin");
    expect(again.code).toBe(1);
    expect(again.out).toBe("");
    expect(again.err).toContain("already exists");
  });

  test.each([
    [[]],
    [["remove", "chrome"]],
    [["create"]],
    [["create", "chrome"]],
    [["create", "chrome", "--scope", "root"]],
    [["create", "chrome", "--scope"]],
    [["create", "bad name", "--scope", "admin"]],
    [["create", "chrome", "extra", "--scope", "admin"]],
    [["revoke"]],
    [["revoke", "chrome", "--scope", "admin"]],
    [["list", "all"]],
    [["list", "--verbose"]],
  ])("rejects %j with usage and exit code 1", async (args) => {
    const result = await key(...args);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Usage:");
    expect(result.out).toBe("");
    expect((await key("list")).out).toBe("No API keys.");
  });
});
