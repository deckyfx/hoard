import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { askPlugin, type PluginCall } from "./run.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-run-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Asks a plugin whose program is `code`. */
const ask = async (code: string, call: Partial<PluginCall> = {}): Promise<unknown> => {
  const script = join(root, `${crypto.randomUUID()}.js`);
  writeFileSync(script, code);
  return askPlugin({
    script,
    method: "resolve",
    params: { url: "https://player.test/1" },
    proxyUrl: null,
    timeoutMs: 10_000,
    ...call,
  });
};

const reply = (rest: string) =>
  `const q = JSON.parse(await Bun.stdin.text()); console.log(JSON.stringify({ id: q.id, ${rest} }));`;

/** How long `work` took, in ms. */
const timed = async (work: () => Promise<unknown>): Promise<number> => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};

describe("running a plugin", () => {
  test("gives its answer, whatever else it prints", async () => {
    expect(await ask(`console.log("hello"); ${reply("result: q.params")}`)).toEqual({
      url: "https://player.test/1",
    });
  });

  test("takes the answer at once, though the plugin would run on", async () => {
    const code = `${reply("result: 1")} setInterval(() => {}, 1000);`;
    expect(await timed(() => ask(code))).toBeLessThan(5000);
  });

  test("a refusal is its own words, without what could be a secret", async () => {
    const code = reply(
      `error: { message: "No video at https://u:p@a.test/v?token=abc\\nfor you" }`,
    );
    await expect(ask(code)).rejects.toThrow("No video at https://a.test/v for you");
  });

  test("a crash is told at once, with what it said", async () => {
    let reason = "";
    const took = await timed(() =>
      ask(`throw new Error("no luck")`).catch((error: Error) => (reason = error.message)),
    );
    expect(reason).toStartWith("It stopped without an answer");
    expect(took).toBeLessThan(5000);
    await expect(ask("process.exit(0)")).rejects.toThrow("It stopped without an answer");
  });

  test("one that hangs is stopped", async () => {
    const code = "await new Promise((done) => setTimeout(done, 60_000));";
    expect(await timed(() => ask(code, { timeoutMs: 500 }).catch(() => null))).toBeLessThan(5000);
    await expect(ask(code, { timeoutMs: 500 })).rejects.toThrow("It gave no answer in 0.5 seconds");
  });

  test.each(["stdout", "stderr"])("one that never stops talking on %s is stopped", (output) =>
    expect(ask(`for (;;) process.${output}.write("x".repeat(65536));`)).rejects.toThrow(
      "It printed too much",
    ),
  );

  test("a caller that leaves stops it", async () => {
    const leaving = new AbortController();
    setTimeout(() => leaving.abort(), 200);
    const code = "await new Promise((done) => setTimeout(done, 60_000));";
    expect(await timed(() => ask(code, { signal: leaving.signal }).catch(() => null))).toBeLessThan(
      5000,
    );
  });

  test("it learns none of Hoard's settings", async () => {
    process.env["HOARD_SECRET"] = "a secret that is long enough to be one";
    try {
      const names = await ask(reply("result: Object.keys(process.env)"));
      expect(names).not.toContain("HOARD_SECRET");
      expect(await ask(reply("result: process.cwd()"))).not.toBe(process.cwd());
    } finally {
      delete process.env["HOARD_SECRET"];
    }
  });

  test("without a proxy it reaches nobody", async () => {
    let asked = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => ((asked += 1), new Response("x")),
    });
    try {
      const code = reply(`result: await fetch("${server.url}").then(() => "in", () => "out")`);
      expect(await ask(code)).toBe("out");
      expect(asked).toBe(0);
    } finally {
      await server.stop(true);
    }
  });
});
