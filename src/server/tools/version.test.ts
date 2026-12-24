import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Effect } from "effect";

import { Tools } from "../ports/Tools.ts";
import { toolsLayer } from "./service.ts";
import { ARIA2 } from "./specs.ts";
import { probeVersion } from "./version.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-tools-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A shell script at `name` in the test folder, made executable. */
const script = (name: string, body: string): string => {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

/** `ARIA2C_PATH`, else `.tools/` in this folder or one above, else the system's. */
const findAria2c = (): string | null => {
  if (Bun.env["ARIA2C_PATH"]?.startsWith("/")) return Bun.env["ARIA2C_PATH"];
  for (let folder = import.meta.dir; folder !== dirname(folder); folder = dirname(folder)) {
    const path = join(folder, ".tools/aria2/aria2c");
    if (existsSync(path)) return path;
  }
  return Bun.which("aria2c");
};

describe("aria2's version line", () => {
  test("is read from the first line", () => {
    expect(ARIA2.parseVersion("aria2 version 1.37.0\nCopyright (C) 2006, 2019\n")).toBe("1.37.0");
    expect(ARIA2.parseVersion("aria2 version 1.36.0\r\n")).toBe("1.36.0");
  });

  test("is not found anywhere else, nor in something like it", () => {
    for (const output of [
      "",
      "Copyright\naria2 version 1.37.0",
      "aria2 version",
      "aria2 version one",
      "aria2c version 1.37.0",
      "aria2 version 1.37.0 extra",
    ]) {
      expect([output, ARIA2.parseVersion(output)]).toEqual([output, null]);
    }
  });
});

describe("a version command", () => {
  test("that prints the version is ok", async () => {
    const path = script("ok", 'echo "aria2 version 1.37.0"; echo "Copyright"');
    expect(await probeVersion(ARIA2, path)).toEqual({ status: "ok", version: "1.37.0" });
  });

  test("of a program that is not there is missing, with where it was looked for", async () => {
    expect(await probeVersion(ARIA2, join(root, "nothing-here"))).toEqual({
      status: "missing",
      reason: `Nothing found at ${join(root, "nothing-here")}.`,
    });
    expect(await probeVersion(ARIA2, "hoard-no-such-program")).toEqual({
      status: "missing",
      reason: "hoard-no-such-program is not on the PATH.",
    });
  });

  test("that prints something else is broken, quoting the first line", async () => {
    const path = script("other", 'printf "curl 8.0\\033[1m\\nmore\\n"');
    expect(await probeVersion(ARIA2, path)).toEqual({
      status: "broken",
      reason: `${path} printed an unrecognised version: "curl 8.0 [1m".`,
    });
    const silent = script("silent", "exit 0");
    expect(await probeVersion(ARIA2, silent)).toEqual({
      status: "broken",
      reason: `${silent} printed no version.`,
    });
  });

  test("that fails, cannot start or takes too long is broken", async () => {
    const failing = script("failing", 'echo "aria2 version 1.37.0"; exit 3');
    expect(await probeVersion(ARIA2, failing)).toEqual({
      status: "broken",
      reason: `${failing} exited with status 3.`,
    });

    const plain = join(root, "not-executable");
    writeFileSync(plain, "aria2 version 1.37.0\n");
    expect(await probeVersion(ARIA2, plain)).toEqual({
      status: "broken",
      reason: `${plain} could not be started: permission denied.`,
    });

    const slow = script("slow", "exec sleep 30");
    const started = performance.now();
    expect(await probeVersion(ARIA2, slow, 200)).toEqual({
      status: "broken",
      reason: `${slow} did not answer within 0.2 seconds.`,
    });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("runs the program with the environment downloads get, certificate settings included", async () => {
    const saved = Bun.env["SSL_CERT_FILE"];
    Bun.env["SSL_CERT_FILE"] = "/etc/hoard-test/ca.pem";
    try {
      // A launcher that answers only when it is given its certificate setting.
      const picky = script(
        "picky",
        '[ "$SSL_CERT_FILE" = /etc/hoard-test/ca.pem ] || exit 4; echo "aria2 version 1.37.0"',
      );
      expect(await probeVersion(ARIA2, picky)).toEqual({ status: "ok", version: "1.37.0" });
    } finally {
      if (saved === undefined) delete Bun.env["SSL_CERT_FILE"];
      else Bun.env["SSL_CERT_FILE"] = saved;
    }
  });

  test("gives up on time when the program exits and leaves its output held open, and stops what it left", async () => {
    // A wrapper that answers, then leaves a background child holding its output.
    const pidFile = join(root, "holder.pid");
    const wrapper = script(
      "holder",
      `echo "aria2 version 1.37.0"; sleep 30 & echo $! > "${pidFile}"; exit 0`,
    );
    const started = performance.now();
    expect(await probeVersion(ARIA2, wrapper, 300)).toEqual({
      status: "broken",
      reason: `${wrapper} did not answer within 0.3 seconds.`,
    });
    expect(performance.now() - started).toBeLessThan(5_000);

    // The background child is stopped too, not left running.
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    // A killed child may stay a zombie until something reaps it, as in a
    // container without an init; Linux shows that state in /proc, as "Z".
    const alive = () => {
      try {
        process.kill(pid, 0);
      } catch {
        return false;
      }
      if (!existsSync("/proc")) return true;
      try {
        const state = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "")[0];
        return state !== "Z";
      } catch {
        // Reaped between the two looks: gone.
        return false;
      }
    };
    for (let tries = 0; tries < 50 && alive(); tries += 1) await Bun.sleep(20);
    expect(alive()).toBe(false);
  });

  const aria2c = findAria2c();
  test.skipIf(aria2c === null)("of the real aria2c is ok", async () => {
    const probe = await probeVersion(ARIA2, aria2c ?? "");
    expect(probe.status).toBe("ok");
    expect(probe.status === "ok" ? probe.version : "").toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("toolsLayer", () => {
  test("runs each version command once, as it is built, and answers from that", async () => {
    const calls = join(root, "calls");
    const path = script("counted", `echo run >> "${calls}"; echo "aria2 version 1.37.0"`);
    const listed = await Effect.runPromise(
      Effect.gen(function* () {
        const tools = yield* Tools;
        return [yield* tools.list, yield* tools.list];
      }).pipe(Effect.provide(toolsLayer({ aria2: { path, source: "env" } }))),
    );
    expect(listed[0]).toEqual([
      {
        id: "aria2",
        name: "aria2",
        role: "Direct links",
        version: "1.37.0",
        status: "ok",
        reason: null,
        source: "env",
        updatable: false,
      },
    ]);
    expect(listed[1]).toEqual(listed[0]);
    expect(readFileSync(calls, "utf8")).toBe("run\n");
  });

  test("lists a missing program with its reason, and logs it, without failing", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const path = join(root, "gone", "aria2c");
    const listed = await Effect.runPromise(
      Tools.use((tools) => tools.list).pipe(
        Effect.provide(toolsLayer({ aria2: { path, source: "image" } })),
      ),
    );
    expect(listed).toEqual([
      {
        id: "aria2",
        name: "aria2",
        role: "Direct links",
        version: null,
        status: "missing",
        reason: `Nothing found at ${path}.`,
        source: "image",
        updatable: false,
      },
    ]);
    expect(warn).toHaveBeenCalledWith(`aria2 is missing: Nothing found at ${path}.`);
    warn.mockRestore();
  });
});
