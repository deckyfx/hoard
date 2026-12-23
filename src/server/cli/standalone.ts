import { Schema } from "effect";

import { Health } from "../../domain/Health.ts";

/** What `hoard --help` prints, and what an unknown command is told. */
export const USAGE = `Usage:
  hoard                serve (also: hoard serve)
  hoard key ...        create, list or delete API keys
  hoard admin ...      set, list or remove admins
  hoard healthcheck    exit 0 when the local server answers, else 1 with the reason
  hoard help           print this

"hoard key" and "hoard admin" list their own commands when run without arguments.`;

/** What `hoard <first argument>` does. */
export type Entry =
  | { readonly kind: "serve" | "key" | "admin" | "healthcheck" | "help" }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * Picks the command from the arguments after `hoard`, before anything reads the
 * secret or opens the database. No arguments serves, as it always has.
 */
export const entryOf = (args: ReadonlyArray<string>): Entry => {
  const [first, ...rest] = args;
  if (first === undefined) return { kind: "serve" };
  if (first === "key" || first === "admin") return { kind: first };
  if (first === "help" || first === "--help" || first === "-h") return { kind: "help" };
  if (first !== "serve" && first !== "healthcheck") {
    return { kind: "unknown", reason: `Unknown command: ${first}` };
  }
  return rest.length > 0
    ? { kind: "unknown", reason: `${first} takes no arguments` }
    : { kind: first };
};

/** The one thing the answer must say; the rest of {@link Health} may change. */
const isOk = Schema.is(Schema.Struct({ status: Health.fields.status }));

/** The JSON in `text`, or `undefined` when it is not JSON. */
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** How long `hoard healthcheck` waits for the answer, in milliseconds. */
export const HEALTHCHECK_TIMEOUT_MS = 3000;

/**
 * Asks the server on this machine whether it is up: `GET /api/health` on the
 * loopback address, which a server bound to `0.0.0.0` answers too.
 *
 * @param port - The port the server listens on.
 * @param timeoutMs - Covers connecting and reading the whole answer.
 * @returns `null` when it answered 200 with `{"status":"ok"}`, else one line
 * saying why not.
 */
export const checkHealth = async (
  port: number,
  timeoutMs: number = HEALTHCHECK_TIMEOUT_MS,
): Promise<string | null> => {
  const url = `http://127.0.0.1:${port}/api/health`;
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) return `${url} answered ${response.status}, not 200`;
    // Read as text, so that the timeout is not mistaken for a body that is not JSON.
    const text = await response.text();
    return isOk(parseJson(text)) ? null : `${url} answered 200 but not {"status":"ok"}`;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return `${url} gave no answer within ${timeoutMs / 1000} s`;
    }
    return `${url} is not reachable`;
  }
};

/** What {@link handleStopSignals} listens on: the process, or a stand-in in tests. */
export interface SignalSource {
  on(event: "SIGINT" | "SIGTERM", listener: () => void): void;
}

/**
 * The first SIGINT or SIGTERM starts a graceful `stop`. Any later one, of either kind,
 * calls `force`: a stop that hangs on a download can then always be ended, the way a
 * second Ctrl+C ends most servers.
 */
export const handleStopSignals = (
  stop: () => Promise<void>,
  force: () => void,
  signals: SignalSource = process,
): void => {
  let stopping = false;
  const onSignal = (): void => {
    if (stopping) return force();
    stopping = true;
    void stop();
  };
  signals.on("SIGINT", onSignal);
  signals.on("SIGTERM", onSignal);
};
