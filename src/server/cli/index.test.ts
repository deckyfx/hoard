import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { storageLayer } from "../db/index.ts";
import { Admins } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { runCommand } from "./index.ts";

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

/** What `admin set` reads as the password. */
let typed: Effect.Effect<string, string> = Effect.succeed("correct horse battery");

/** Runs one command and returns what it printed. */
const hoard = async (...args: ReadonlyArray<string>) => {
  stdout.mockClear();
  stderr.mockClear();
  process.exitCode = 0;
  await Effect.runPromise(
    runCommand(args, databasePath(), typed).pipe(Effect.provide(storage(), { local: true })),
  );
  return {
    out: stdout.mock.calls.join("\n"),
    err: stderr.mock.calls.join("\n"),
    code: process.exitCode,
  };
};

/** Runs `hoard key …`. */
const key = (...args: ReadonlyArray<string>) => hoard("key", ...args);

/** Runs `hoard admin …`. */
const admin = (...args: ReadonlyArray<string>) => hoard("admin", ...args);

describe("hoard key", () => {
  test("create prints a working secret once, alone on stdout", async () => {
    const created = await key("create", "chrome");
    expect(created.code).toBe(0);
    expect(created.out).toMatch(/^hk_[A-Za-z0-9_-]{43}$/);
    expect(created.err).not.toContain(created.out);

    const info = await Effect.runPromise(
      ApiKeys.use((keys) => keys.authenticate(created.out)).pipe(
        Effect.provide(storage(), { local: true }),
      ),
    );
    expect(info.name).toBe("chrome");

    const listed = await key("list");
    expect(listed.out).toContain("chrome");
    expect(listed.out).toContain("LAST USED");
    expect(listed.out).not.toContain("hk_");
  });

  test("every command names the database it used, off stdout", async () => {
    for (const args of [
      ["key", "create", "chrome"],
      ["key", "list"],
      ["key", "delete", "chrome"],
      ["admin", "set", "owner"],
      ["admin", "list"],
    ]) {
      const result = await hoard(...args);
      expect(result.err).toContain(`Database: ${databasePath()}`);
      expect(result.out).not.toContain(databasePath());
    }
  });

  test("delete removes a key from the list and reports a missing one", async () => {
    await key("create", "chrome");
    await key("create", "phone");
    const deleted = await key("delete", "chrome");
    expect(deleted).toMatchObject({ code: 0 });
    expect(deleted.out).toContain('Deleted key "chrome"');
    const listed = (await key("list")).out;
    expect(listed).not.toContain("chrome");
    expect(listed).toContain("phone");
    expect(listed).not.toContain("REVOKED");

    const again = await key("delete", "chrome");
    expect(again.code).toBe(1);
    expect(again.err).toContain('No key is named "chrome"');
  });

  test("revoke is gone: delete replaces it", async () => {
    await key("create", "chrome");
    const result = await key("revoke", "chrome");
    expect(result.code).toBe(1);
    expect(result.err).toContain("Unknown command: revoke");
    expect((await key("list")).out).toContain("chrome");
  });

  test("create refuses a name in use", async () => {
    await key("create", "chrome");
    const again = await key("create", "chrome");
    expect(again.code).toBe(1);
    expect(again.out).toBe("");
    expect(again.err).toContain("already exists");
  });

  test.each([
    [[]],
    [["remove", "chrome"]],
    [["create"]],
    [["create", "chrome", "--scope", "admin"]],
    [["create", "bad name"]],
    [["create", "chrome", "extra"]],
    [["delete"]],
    [["delete", "chrome", "--scope", "admin"]],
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

describe("hoard admin", () => {
  afterEach(() => {
    typed = Effect.succeed("correct horse battery");
  });

  /** Whether `password` signs `username` in. */
  const signsIn = (username: string, password: string) =>
    Effect.runPromise(
      Admins.use((admins) => admins.login(username, password)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
        Effect.provide(storage(), { local: true }),
      ),
    );

  test("set creates an admin, then resets its password", async () => {
    expect((await admin("list")).out).toContain("hoard admin set");
    const created = await admin("set", "owner");
    expect(created).toMatchObject({ code: 0 });
    expect(created.out).toContain('Created admin "owner"');
    expect(await signsIn("owner", "correct horse battery")).toBe(true);

    typed = Effect.succeed("another long password");
    const reset = await admin("set", "owner");
    expect(reset.out).toContain("ended their sessions");
    expect(await signsIn("owner", "correct horse battery")).toBe(false);
    expect(await signsIn("owner", "another long password")).toBe(true);

    const listed = await admin("list");
    expect(listed.out).toContain("owner");
    expect(listed.out).not.toContain("argon2");
    expect(listed.out).not.toContain("another long password");
  });

  test("set refuses a short password and an unreadable one", async () => {
    typed = Effect.succeed("short");
    expect(await admin("set", "owner")).toMatchObject({
      code: 1,
      err: expect.stringContaining("at least 8"),
    });
    typed = Effect.fail("The passwords differ");
    expect(await admin("set", "owner")).toMatchObject({
      code: 1,
      err: expect.stringContaining("differ"),
    });
    expect((await admin("list")).out).toContain("No admins");
  });

  test("remove refuses the last admin and an unknown one", async () => {
    await admin("set", "owner");
    await admin("set", "helper");
    expect(await admin("remove", "helper")).toMatchObject({ code: 0 });
    expect(await admin("remove", "helper")).toMatchObject({
      code: 1,
      err: expect.stringContaining("No admin"),
    });
    expect(await admin("remove", "owner")).toMatchObject({
      code: 1,
      err: expect.stringContaining("last admin"),
    });
    expect((await admin("list")).out).toContain("owner");
  });

  test.each([
    [[]],
    [["set"]],
    [["set", "bad name"]],
    [["set", "owner", "hunter2hunter2"]],
    [["set", "owner", "--password", "hunter2hunter2"]],
    [["remove"]],
    [["list", "all"]],
    [["create", "owner"]],
  ])("rejects %j with usage and exit code 1", async (args) => {
    const result = await admin(...args);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Usage:");
    expect(result.out).toBe("");
    expect((await admin("list")).out).toContain("No admins");
  });
});
