import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventEmitter } from "node:events";

import { checkHealth, entryOf, handleStopSignals } from "./standalone.ts";

describe("entryOf", () => {
  test("serves with no argument, and by name", () => {
    expect(entryOf([])).toEqual({ kind: "serve" });
    expect(entryOf(["serve"])).toEqual({ kind: "serve" });
  });

  test("keeps key and admin, with whatever follows", () => {
    expect(entryOf(["key", "list"])).toEqual({ kind: "key" });
    expect(entryOf(["admin", "--help"])).toEqual({ kind: "admin" });
  });

  test("answers help in three spellings", () => {
    for (const word of ["help", "--help", "-h"]) expect(entryOf([word])).toEqual({ kind: "help" });
  });

  test("refuses an unknown command and extra arguments", () => {
    expect(entryOf(["nope"])).toMatchObject({ kind: "unknown", reason: "Unknown command: nope" });
    expect(entryOf(["healthcheck", "x"]).kind).toBe("unknown");
    expect(entryOf(["serve", "--port"]).kind).toBe("unknown");
    expect(entryOf(["--port=1"]).kind).toBe("unknown");
  });
});

/** Answers every request with `reply`, on a free port. */
const answering = (reply: (request: Request) => Response | Promise<Response>) =>
  Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: reply });

/** A port nothing listens on. */
const closedPort = (): number => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = server.port ?? 0;
  void server.stop(true);
  return port;
};

describe("checkHealth", () => {
  test("accepts 200 with status ok, whatever else the answer says", async () => {
    const server = answering(() =>
      Response.json({ status: "ok", name: "hoard", version: "9.9.9" }),
    );
    expect(await checkHealth(server.port ?? 0)).toBeNull();
    await server.stop(true);
  });

  test("asks for /api/health on the loopback address", async () => {
    const seen: string[] = [];
    const server = answering((request) => {
      seen.push(new URL(request.url).pathname);
      return Response.json({ status: "ok" });
    });
    expect(await checkHealth(server.port ?? 0)).toBeNull();
    expect(seen).toEqual(["/api/health"]);
    await server.stop(true);
  });

  test("names a server that is down", async () => {
    expect(await checkHealth(closedPort())).toContain("is not reachable");
  });

  test("refuses another body, another status and a redirect", async () => {
    const cases: ReadonlyArray<readonly [() => Response, string]> = [
      [() => Response.json({ status: "starting" }), 'not {"status":"ok"}'],
      [() => new Response("<html>ok</html>"), 'not {"status":"ok"}'],
      [() => Response.json({ name: "hoard" }), 'not {"status":"ok"}'],
      [() => Response.json({ status: "ok" }, { status: 503 }), "answered 503"],
      [() => Response.redirect("http://127.0.0.1:1/", 302), "answered 302"],
    ];
    for (const [reply, reason] of cases) {
      const server = answering(reply);
      expect(await checkHealth(server.port ?? 0)).toContain(reason);
      await server.stop(true);
    }
  });

  test("gives up on a server that never answers", async () => {
    const server = answering(() => new Promise<Response>(() => {}));
    const started = performance.now();
    expect(await checkHealth(server.port ?? 0, 100)).toContain("no answer within 0.1 s");
    expect(performance.now() - started).toBeLessThan(2000);
    await server.stop(true);
  });

  test("gives up on a body that never ends", async () => {
    const server = answering(
      () => new Response(new ReadableStream({ start: () => {} }), { status: 200 }),
    );
    expect(await checkHealth(server.port ?? 0, 100)).toContain("no answer within");
    await server.stop(true);
  });
});

/** Runs `bun src/server/index.ts` with only what the test sets, so no secret leaks in. */
const hoard = (directory: string, env: Record<string, string>, ...args: string[]) =>
  Bun.spawn([process.execPath, join(import.meta.dir, "../index.ts"), ...args], {
    cwd: directory,
    env: {
      PATH: process.env["PATH"] ?? "",
      DATABASE_PATH: join(directory, "data", "hoard.db"),
      DOWNLOAD_DIR: join(directory, "downloads"),
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

/** What a finished process printed and its exit code. */
const finished = async (child: ReturnType<typeof hoard>) => {
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
};

describe("the hoard command", () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "hoard-standalone-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  for (const word of ["help", "--help", "-h"]) {
    test(`${word} prints the usage and exits 0, with no secret and no files`, async () => {
      const { out, err, code } = await finished(hoard(directory, {}, word));
      expect(code).toBe(0);
      expect(err).toBe("");
      for (const command of ["serve", "key", "admin", "healthcheck"])
        expect(out).toContain(command);
      expect(readdirSync(directory)).toEqual([]);
    });
  }

  test("an unknown command prints the usage on stderr and exits 1", async () => {
    const { out, err, code } = await finished(hoard(directory, {}, "--nope"));
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("Unknown command: --nope");
    expect(err).toContain("healthcheck");
    expect(readdirSync(directory)).toEqual([]);
  });

  describe("healthcheck", () => {
    test("exits 0 and prints nothing when the server is up", async () => {
      const server = answering(() => Response.json({ status: "ok", name: "hoard" }));
      const { out, err, code } = await finished(
        hoard(directory, { SERVER_PORT: String(server.port) }, "healthcheck"),
      );
      expect({ out, err, code }).toEqual({ out: "", err: "", code: 0 });
      expect(readdirSync(directory)).toEqual([]);
      await server.stop(true);
    });

    test("exits 1 with one line on stderr when it is down", async () => {
      const { out, err, code } = await finished(
        hoard(directory, { SERVER_PORT: String(closedPort()) }, "healthcheck"),
      );
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err.trimEnd().split("\n")).toHaveLength(1);
      expect(err).toStartWith("unhealthy: ");
      expect(readdirSync(directory)).toEqual([]);
    });

    test("exits 1 when the body is wrong, and reads SERVER_PORT, default 3000", async () => {
      const server = answering(() => Response.json({ status: "down" }));
      const wrong = await finished(
        hoard(directory, { SERVER_PORT: String(server.port) }, "healthcheck"),
      );
      expect(wrong.code).toBe(1);
      expect(wrong.err).toContain('not {"status":"ok"}');
      await server.stop(true);

      // Without SERVER_PORT it asks port 3000. Whether something answers there on this machine is
      // not the test's business: a healthy server exits 0 quietly, anything else names the address.
      const fallback = await finished(hoard(directory, {}, "healthcheck"));
      if (fallback.code === 0) expect(fallback.err).toBe("");
      else expect(fallback.err).toContain("127.0.0.1:3000/api/health");
      const invalid = await finished(hoard(directory, { SERVER_PORT: "x" }, "healthcheck"));
      expect(invalid.code).toBe(1);
      expect(invalid.err).toContain("SERVER_PORT must be");
    });
  });
});

// Starting for real needs aria2c: only where one is installed.
const aria2 = Bun.env["ARIA2C_PATH"] || Bun.which("aria2c") || undefined;

describe("handleStopSignals", () => {
  /** A stand-in for the process: emits the signals it is told to. */
  const signals = () => {
    const emitter = new EventEmitter();
    return {
      source: {
        on: (event: "SIGINT" | "SIGTERM", listener: () => void) => void emitter.on(event, listener),
      },
      send: (event: "SIGINT" | "SIGTERM") => emitter.emit(event),
    };
  };

  test("the first signal stops gracefully, once", () => {
    const { source, send } = signals();
    let stops = 0;
    let forces = 0;
    handleStopSignals(
      async () => void (stops += 1),
      () => void (forces += 1),
      source,
    );
    send("SIGTERM");
    expect({ stops, forces }).toEqual({ stops: 1, forces: 0 });
  });

  test.each([
    ["SIGTERM", "SIGTERM"],
    ["SIGINT", "SIGINT"],
    ["SIGINT", "SIGTERM"],
    ["SIGTERM", "SIGINT"],
  ] as const)("%s then %s forces the exit, and the stop runs only once", (first, second) => {
    const { source, send } = signals();
    let stops = 0;
    let forces = 0;
    // A stop that never ends, as one stuck on a download would.
    const stuck = () => {
      stops += 1;
      return new Promise<void>(() => undefined);
    };
    handleStopSignals(stuck, () => void (forces += 1), source);
    send(first);
    send(second);
    send(second);
    expect({ stops, forces }).toEqual({ stops: 1, forces: 2 });
  });
});

describe("a running server", () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "hoard-standalone-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  test.skipIf(aria2 === undefined)(
    "passes its own healthcheck, and logs one line when it stops and one when it has",
    async () => {
      const env = {
        SERVER_PORT: String(closedPort()),
        SERVER_HOST: "0.0.0.0",
        ARIA2C_PATH: aria2 ?? "aria2c",
      };
      const server = hoard(directory, env);
      try {
        const reader = server.stdout.getReader();
        let seen = "";
        const decoder = new TextDecoder();
        while (!seen.includes("Hoard listening")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error(`Hoard did not start: ${seen}`);
          seen += decoder.decode(chunk.value);
        }

        const healthy = await finished(hoard(directory, env, "healthcheck"));
        expect({ out: healthy.out, err: healthy.err, code: healthy.code }).toEqual({
          out: "",
          err: "",
          code: 0,
        });

        server.kill("SIGTERM");
        let rest = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
          rest += decoder.decode(chunk.value);
        }
        expect(await server.exited).toBe(0);
        const lines = (seen + rest).trimEnd().split("\n");
        expect(lines.at(-2)).toBe("Hoard is stopping");
        expect(lines.at(-1)).toBe("Hoard has stopped");
        expect(lines.filter((line) => line.includes("stopping"))).toHaveLength(1);

        // The secret reaches neither stream.
        const secret = readFileSync(join(directory, "data", "secret.key"), "utf8").trim();
        expect(seen + rest).not.toContain(secret);
        expect(await new Response(server.stderr).text()).not.toContain(secret);
      } finally {
        // A failed assertion above must not leave the server (and its aria2c) running.
        if (server.exitCode === null) server.kill("SIGKILL");
      }
    },
  );
});
