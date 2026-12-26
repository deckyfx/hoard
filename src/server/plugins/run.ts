/**
 * Runs a plugin: one process for one question, with only what it needs. The
 * process is Hoard's own executable acting as Bun, so no other runtime is
 * needed. It gets a question as a line of JSON-RPC on standard input and
 * answers with one on standard output.
 *
 * This keeps a faulty plugin from harming Hoard. It is not a sandbox: a plugin
 * runs as Hoard's user, so only one whose author is trusted may be installed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PLUGIN_LIMITS } from "../../domain/Plugin.ts";
import { childEnvironment } from "../engines/aria2.ts";

/** Why a plugin gave no answer, in words that are safe to show. */
export class PluginProblem extends Error {
  override readonly name = "PluginProblem";
}

/** One question for a plugin. */
export interface PluginCall {
  /** Absolute path of its `plugin.js`. */
  readonly script: string;
  readonly method: "info" | "resolve";
  readonly params: object;
  /** The proxy its requests go through, with the login; `null` leaves it no way out. */
  readonly proxyUrl: string | null;
  readonly timeoutMs: number;
  /** Stops it. */
  readonly signal?: AbortSignal;
}

/** Longest reason kept from a plugin's own words. */
const MAX_REASON = 300;

/** Nothing listens there, so a plugin sent to it reaches nobody. */
const NOWHERE = "http://127.0.0.1:9";

/** A plugin's words, on one line, without logins or the query strings of addresses, which can hold tokens. */
const plain = (text: string): string =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\/\/[^\s/@]+@/g, "//")
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .trim()
    .slice(0, MAX_REASON);

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && name in value
    ? (value as Readonly<Record<string, unknown>>)[name]
    : undefined;

/** Kills the plugin and everything it started. */
const killGroup = (child: Bun.Subprocess): void => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // It is gone already.
  }
};

/** The answer to the question, from the lines printed so far; `undefined` when it is not there yet. */
const answerIn = (lines: ReadonlyArray<string>): { readonly value: unknown } | undefined => {
  for (const line of lines) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      // A plugin's own chatter.
      continue;
    }
    if (field(message, "id") !== 1) continue;
    const error = field(message, "error");
    if (error !== undefined && error !== null) {
      const reason = field(error, "message");
      throw new PluginProblem(
        typeof reason === "string" ? plain(reason) || "It failed" : "It failed",
      );
    }
    return { value: field(message, "result") };
  }
  return undefined;
};

/** Counts what a plugin prints, on both outputs together. */
class Printed {
  private size = 0;

  /** @throws {@link PluginProblem} once it is more than a plugin may print. */
  add(chunk: Uint8Array): void {
    this.size += chunk.byteLength;
    if (this.tooMuch) throw new PluginProblem("It printed too much");
  }

  get tooMuch(): boolean {
    return this.size > PLUGIN_LIMITS.outputBytes;
  }
}

/** Reads the answer, and stops reading once it is there. */
const readAnswer = async (
  stream: ReadableStream<Uint8Array>,
  printed: Printed,
): Promise<unknown> => {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    printed.add(chunk);
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    const answer = answerIn(lines);
    if (answer !== undefined) return answer.value;
  }
  const answer = answerIn([pending]);
  if (answer === undefined) throw new PluginProblem("It stopped without an answer");
  return answer.value;
};

/** The last line a plugin wrote about what went wrong. Reads to the end, or it could block. */
const lastWords = async (stream: ReadableStream<Uint8Array>, printed: Printed): Promise<string> => {
  const decoder = new TextDecoder();
  let tail = "";
  for await (const chunk of stream) {
    printed.add(chunk);
    tail = (tail + decoder.decode(chunk, { stream: true })).slice(-4096);
  }
  return plain(tail.trim().split("\n").at(-1) ?? "");
};

/**
 * Asks a plugin one question. Whatever happens, the process has ended when
 * this returns, and nothing it wrote to its folder stays.
 *
 * @returns Its answer, unchecked.
 * @throws {@link PluginProblem} when it gives none.
 */
export const askPlugin = async (call: PluginCall): Promise<unknown> => {
  const folder = mkdtempSync(join(tmpdir(), "hoard-plugin-"));
  const proxy = call.proxyUrl ?? NOWHERE;
  let child: Bun.Subprocess<Blob, "pipe", "pipe"> | null = null;
  let timedOut = false;
  const stop = () => {
    if (child !== null) killGroup(child);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, call.timeoutMs);
  call.signal?.addEventListener("abort", stop, { once: true });
  try {
    const question = { jsonrpc: "2.0", id: 1, method: call.method, params: call.params };
    try {
      child = Bun.spawn([process.execPath, "--no-install", call.script], {
        stdio: [new Blob([`${JSON.stringify(question)}\n`]), "pipe", "pipe"],
        // A folder of its own, so no `.env` or `bunfig.toml` is read from elsewhere.
        cwd: folder,
        env: {
          ...childEnvironment(),
          HOME: folder,
          TMPDIR: folder,
          BUN_BE_BUN: "1",
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
          NO_PROXY: "",
        },
        // Its own process group, so a stop reaches what it started too.
        detached: true,
      });
    } catch {
      throw new PluginProblem("It could not be started");
    }
    if (call.signal?.aborted === true) stop();
    const printed = new Printed();
    const words = lastWords(child.stderr, printed).catch(() => {
      // Ends the wait for its answer as well.
      stop();
      return "";
    });
    try {
      return await readAnswer(child.stdout, printed);
    } catch (error) {
      stop();
      if (timedOut) {
        throw new PluginProblem(`It gave no answer in ${call.timeoutMs / 1000} seconds`);
      }
      if (printed.tooMuch) throw new PluginProblem("It printed too much");
      if (!(error instanceof PluginProblem)) throw new PluginProblem("It failed");
      const said = await words;
      throw error.message === "It stopped without an answer" && said !== ""
        ? new PluginProblem(`It stopped without an answer: ${said}`)
        : error;
    }
  } finally {
    clearTimeout(timer);
    call.signal?.removeEventListener("abort", stop);
    if (child !== null) {
      stop();
      await child.exited;
    }
    rmSync(folder, { recursive: true, force: true });
  }
};
