import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { feedLine } from "./password.ts";

describe("feedLine", () => {
  test("ends at Enter and keeps what follows for the next line", () => {
    expect(feedLine("", "pw1\rpw2\r")).toEqual({
      value: "pw1",
      end: "line",
      rest: "pw2\r",
      skipLf: true,
    });
    expect(feedLine("", "pw1\npw2")).toMatchObject({ value: "pw1", end: "line", rest: "pw2" });
    expect(feedLine("pw", "1\r")).toMatchObject({ value: "pw1", end: "line", rest: "" });
  });

  test("goes on when the line has not ended", () => {
    expect(feedLine("a", "bc")).toEqual({ value: "abc", end: null, rest: "", skipLf: false });
  });

  test("treats CR LF as one line break, even when the chunks split it", () => {
    expect(feedLine("", "pw1\r\npw2\r\n")).toMatchObject({ value: "pw1", rest: "\npw2\r\n" });
    const next = feedLine("", "\npw2\r\n", true);
    expect(next).toMatchObject({ value: "pw2", end: "line", rest: "\n", skipLf: true });
    // A lone LF after a CR line is skipped only once.
    expect(feedLine("", "\n\nx\r", true)).toMatchObject({ value: "", end: "line", rest: "x\r" });
  });

  test("applies backspace, counts code points, and cancels on Ctrl-C", () => {
    expect(feedLine("", "ab\u007fc\r").value).toBe("ac");
    expect(feedLine("", "a\u{1F600}\bb\r").value).toBe("ab");
    expect(feedLine("abc", "\u0003 ignored")).toMatchObject({ end: "cancel", rest: "" });
    expect(feedLine("secret", "\u0004")).toMatchObject({ value: "secret", end: "line" });
  });
});

/** The repository root, where the child process imports from. */
const ROOT = join(import.meta.dir, "..", "..", "..");

/**
 * Runs `readPassword` in a child process on a pseudo-terminal, types `typed`
 * (one write per element, a moment apart), and returns its outcome.
 */
const readOnTerminal = async (typed: ReadonlyArray<string>): Promise<string> => {
  let output = "";
  const child = Bun.spawn(
    [
      "bun",
      "-e",
      `import { Effect } from "effect";
       import { readPassword } from "./src/server/cli/password.ts";
       const exit = await Effect.runPromiseExit(readPassword);
       console.log("RESULT " + (exit._tag === "Success" ? "ok:" + exit.value : "failed"));
       process.exit(0);`,
    ],
    {
      cwd: ROOT,
      terminal: {
        cols: 80,
        rows: 24,
        data: (_terminal, data) => {
          output += new TextDecoder().decode(data);
        },
      },
    },
  );
  const watchdog = setTimeout(() => child.kill(), 8000);
  try {
    // The prompt is up once it has been written.
    const exited = child.exited.then(() => true);
    while (!output.includes("Password: ")) {
      // A child that dies before the prompt must end the wait, not hang it.
      if (await Promise.race([exited, Bun.sleep(20).then(() => false)])) {
        throw new Error(`the child exited before the prompt: ${output}`);
      }
    }
    for (const text of typed) {
      child.terminal?.write(text);
      await Bun.sleep(100);
    }
    await child.exited;
  } finally {
    clearTimeout(watchdog);
  }
  return /RESULT (.*)/.exec(output)?.[1]?.trim() ?? "hung";
};

describe.skipIf(process.platform === "win32")("readPassword on a terminal", () => {
  const PASSWORD = "typed-on-a-tty";

  test("reads the two lines when they are typed one at a time", async () => {
    expect(await readOnTerminal([`${PASSWORD}\r`, `${PASSWORD}\r`])).toBe(`ok:${PASSWORD}`);
  });

  test("keeps the second line when both arrive in one chunk", async () => {
    expect(await readOnTerminal([`${PASSWORD}\r${PASSWORD}\r`])).toBe(`ok:${PASSWORD}`);
    expect(await readOnTerminal([`${PASSWORD}\r\n${PASSWORD}\r\n`])).toBe(`ok:${PASSWORD}`);
  });

  test("keeps a part of the second line that arrives with the first", async () => {
    expect(
      await readOnTerminal([`${PASSWORD}\r${PASSWORD.slice(0, 5)}`, `${PASSWORD.slice(5)}\r`]),
    ).toBe(`ok:${PASSWORD}`);
  });

  test("still refuses two different lines in one chunk", async () => {
    expect(await readOnTerminal(["first-password\rsecond-password\r"])).toBe("failed");
  });
});
