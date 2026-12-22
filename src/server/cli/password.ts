import { Effect } from "effect";

/** Asks for a password. Fails with a message to print. */
export type PasswordReader = Effect.Effect<string, string>;

/** What {@link feedLine} found in a chunk of typed input. */
export interface LineFeed {
  /** The line so far, with backspaces applied. */
  readonly value: string;
  /** Why the line stopped: Enter or Ctrl-D, Ctrl-C, or `null` when it goes on. */
  readonly end: "line" | "cancel" | null;
  /** Input after the line's end: the start of the next line, when a paste held several. */
  readonly rest: string;
  /** The line ended with `\r`, so a `\n` right after belongs to the same line break. */
  readonly skipLf: boolean;
}

/**
 * Adds a chunk of raw terminal input to the line being typed. A chunk may hold
 * more than one line (a paste, an auto-typer, `pw\rpw\r`); the part after the
 * first line break comes back as `rest` for the next prompt, never dropped.
 *
 * @param value - The line so far.
 * @param chunk - What arrived.
 * @param skipLf - Whether the previous line ended with `\r`, whose `\n` is skipped.
 */
export const feedLine = (value: string, chunk: string, skipLf = false): LineFeed => {
  let line = value;
  let skip = skipLf;
  let consumed = 0;
  for (const char of chunk) {
    consumed += char.length;
    if (skip) {
      skip = false;
      if (char === "\n") continue;
    }
    if (char === "\r" || char === "\n" || char === "\u0004") {
      return { value: line, end: "line", rest: chunk.slice(consumed), skipLf: char === "\r" };
    }
    if (char === "\u0003") return { value: line, end: "cancel", rest: "", skipLf: false };
    if (char === "\u007f" || char === "\b") line = [...line].slice(0, -1).join("");
    else line += char;
  }
  return { value: line, end: null, rest: "", skipLf: skip };
};

/**
 * A reader of hidden lines from the terminal. Input that arrives after one
 * line's end is kept for the next call, so both password lines of a paste
 * count.
 *
 * The terminal goes into raw mode (no echo) before the first prompt is shown
 * and stays there until `close`, so text pasted or auto-typed the moment the
 * prompt appears is never echoed, not even between the two lines.
 */
const hiddenLines = () => {
  let pending = "";
  let skipLf = false;
  let raw = false;
  /**
   * Reads a line from the terminal without echoing it.
   *
   * @param prompt - Written to stderr, so stdout stays clean.
   */
  const read = (prompt: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const stdin = process.stdin;
      let value = "";
      let listening = false;
      /** Takes a chunk; returns whether the line ended. */
      const take = (chunk: string): boolean => {
        const fed = feedLine(value, chunk, skipLf);
        value = fed.value;
        skipLf = fed.skipLf;
        if (fed.end === null) return false;
        pending = fed.rest;
        if (listening) {
          stdin.off("data", onData);
          // Paused, not reset: what is typed before the next prompt waits unechoed.
          stdin.pause();
        }
        process.stderr.write("\n");
        if (fed.end === "cancel") reject(new Error("Cancelled"));
        else resolve(value);
        return true;
      };
      const onData = (chunk: string) => void take(chunk);
      if (!raw) {
        stdin.setRawMode(true);
        raw = true;
      }
      process.stderr.write(prompt);
      const carried = pending;
      pending = "";
      if (take(carried)) return;
      listening = true;
      stdin.setEncoding("utf8");
      stdin.resume();
      stdin.on("data", onData);
    });
  /** Gives the terminal back its normal mode. */
  const close = (): void => {
    if (raw) process.stdin.setRawMode(false);
    raw = false;
    process.stdin.pause();
  };
  return { read, close };
};

/**
 * The password of `admin set`: typed twice at a terminal, without echo, or
 * the whole of stdin, less one final line break, when stdin is not a terminal.
 * Never an argument, which would land in shell history and `ps`.
 */
export const readPassword: PasswordReader = Effect.tryPromise({
  try: async () => {
    if (!process.stdin.isTTY) return (await Bun.stdin.text()).replace(/\r?\n$/, "");
    const lines = hiddenLines();
    try {
      const first = await lines.read("Password: ");
      const second = await lines.read("Repeat it: ");
      if (first !== second) throw new Error("The passwords differ");
      return first;
    } finally {
      lines.close();
    }
  },
  catch: (error) => (error instanceof Error ? error.message : String(error)),
});
