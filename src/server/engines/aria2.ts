import { closeSync } from "node:fs";
import { resolve } from "node:path";

import { Effect, Layer, Queue, Stream } from "effect";

import { sanitizeFileName } from "../jobs/fileName.ts";
import { HostGuard } from "../jobs/hostGuard.ts";
import {
  DownloadEngine,
  EngineError,
  type EngineProgress,
  type EngineRequest,
  type Note,
} from "../ports/DownloadEngine.ts";
import { openCookieFile } from "./cookieFile.ts";
import { type GuardProxy, startGuardProxy } from "./guardProxy.ts";
import {
  isComplete,
  markComplete,
  shownFileName,
  prepareStaging,
  publishStaged,
  clearStaging,
  removeJobFiles,
  stagingDirectory,
} from "./partialFiles.ts";

/** Settings of the aria2 engine. */
export interface Aria2Options {
  readonly aria2cPath: string;
  /** Pause between aria2's own retries. */
  readonly retryWaitSeconds?: number;
}

/** How long aria2 gets to save its state before it is killed. */
const STOP_TIMEOUT_MS = 10_000;

/** aria2's exit status for downloads it left unfinished when told to stop. */
const EXIT_UNFINISHED = 7;

/** aria2's exit status when the server cannot continue a partial file. */
const EXIT_CANNOT_RESUME = 8;

/** Messages for aria2's exit statuses. Its own output is never passed on. */
const EXIT_REASONS: Readonly<Record<number, string>> = {
  2: "The server timed out",
  3: "The server has no such file",
  5: "The download was too slow",
  6: "Network error",
  9: "Not enough disk space",
  19: "Could not resolve the host",
  22: "The server answered with an error",
  23: "Too many redirects",
  24: "The server refused the login",
  29: "The server is temporarily unavailable",
};

/**
 * Only what aria2 needs; in particular not the server's secret. The Tools
 * page's version check uses it too, so it runs aria2c as downloads do.
 */
export const childEnvironment = (): Record<string, string> => {
  const names = ["PATH", "LD_LIBRARY_PATH", "SSL_CERT_FILE", "SSL_CERT_DIR"];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = Bun.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
};

/** Reads `[#id 10B/20B(50%) CN:1 DL:5B ETA:2s]`, aria2's progress line. */
export const parseReadout = (line: string): Omit<EngineProgress, "fileName"> | null => {
  const amounts = /^\[#\w+ (\d+)B\/(\d+)B/.exec(line);
  if (!amounts) return null;
  const [, done, size] = amounts;
  // aria2 has not heard from the server yet; keep what is already known.
  if (done === "0" && size === "0") return null;
  return {
    doneBytes: Number(done),
    sizeBytes: Number(size) > 0 ? Number(size) : null,
    speedBps: Number(/ DL:(\d+)B/.exec(line)?.[1] ?? 0),
  };
};

/**
 * The file given to aria2 on standard input, which keeps the URL, referer and
 * user agent off the command line.
 */
export const inputFile = (
  request: EngineRequest,
  fileName: string | null,
  user: string,
  password: string,
): Uint8Array => {
  const url = new URL(request.url).href;
  const options: ReadonlyArray<readonly [name: string, value: string | null]> = [
    ["out", fileName],
    ["referer", request.referer],
    ["user-agent", request.userAgent],
    ["all-proxy-user", user],
    ["all-proxy-passwd", password],
    // One line each: the option may be given many times.
    ...Object.entries(request.headers ?? {}).map(
      ([name, value]) => ["header", `${name}: ${value}`] as const,
    ),
  ];
  const lines = options.flatMap(([name, value]) => {
    if (value === null || value === "") return [];
    if (/[\u0000-\u001f]/.test(value)) throw new Error(`Control character in ${name}`);
    return [`  ${name}=${value}`];
  });
  return new TextEncoder().encode([url, ...lines, ""].join("\n"));
};

/** How one aria2 process ended. */
interface Outcome {
  /** `null` when the file is complete. */
  readonly failure: string | null;
  /** Something outside Hoard told aria2 to stop. */
  readonly signalled: boolean;
  /** The partial file is useless: the server can only send the whole file. */
  readonly cannotResume: boolean;
}

/** A running aria2 process. */
interface Transfer {
  readonly done: Promise<Outcome>;
  /**
   * Lets aria2 save its state and waits until it has exited. Reports how it
   * ended, `null` if that could not be read.
   */
  stop(): Promise<Outcome | null>;
}

/**
 * Starts one aria2 process for one job. One process per job, not RPC: cookies
 * are only domain scoped when aria2 loads them from a cookie file, that option
 * is process wide, and a `Cookie` header would follow redirects to any host.
 */
const launch = (
  options: Aria2Options,
  proxy: GuardProxy,
  request: EngineRequest,
  onProgress: (progress: EngineProgress) => void,
): Transfer => {
  const staging = stagingDirectory(request.directory, request.jobId);
  // A partial file keeps its name, whatever the server suggests this time.
  const existing = prepareStaging(staging);
  const out = existing ?? request.fileName;

  let kill = () => {};
  const session = proxy.open(() => kill());
  let cookies: number | null = null;
  const spawn = () => {
    cookies = openCookieFile(request.cookies);
    return Bun.spawn(
      [
        options.aria2cPath,
        "--no-conf=true",
        "--no-netrc=true",
        "--input-file=-",
        `--dir=${staging}`,
        `--stop-with-process=${process.pid}`,
        // `--always-resume=false` would be the way to start over when a server
        // cannot resume, but aria2 1.37.0 aborts on an assertion with it.
        "--continue=true",
        "--allow-overwrite=false",
        "--auto-file-renaming=false",
        "--auto-save-interval=5",
        "--file-allocation=none",
        "--max-connection-per-server=4",
        "--split=4",
        "--min-split-size=16M",
        "--max-tries=5",
        `--retry-wait=${options.retryWaitSeconds ?? 5}`,
        // A torrent or metalink would name further URLs and files.
        "--follow-torrent=false",
        "--follow-metalink=false",
        "--proxy-method=tunnel",
        `--all-proxy=${session.url}`,
        "--console-log-level=error",
        // aria2 buffers piped output; only this periodic summary flushes it.
        "--summary-interval=1",
        "--download-result=hide",
        "--human-readable=false",
        "--truncate-console-readout=false",
        "--enable-color=false",
        // One process per download, so this limit is this download's alone. Read
        // when it starts or resumes: a running aria2 keeps the limit it began with.
        ...(request.speedLimit === null ? [] : [`--max-download-limit=${request.speedLimit}`]),
        ...(cookies === null ? [] : ["--load-cookies=/dev/fd/3"]),
      ],
      {
        stdio: [
          inputFile(request, out, session.user, session.password),
          "pipe",
          "ignore",
          ...(cookies === null ? [] : [cookies]),
        ],
        cwd: staging,
        env: childEnvironment(),
        // A terminal's Ctrl+C must reach the server only, which then stops aria2.
        detached: true,
      },
    );
  };

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn();
  } catch (error) {
    session.close();
    throw error;
  } finally {
    // The child has its own copy of the descriptor.
    if (cookies !== null) closeSync(cookies);
  }
  kill = () => child.kill("SIGTERM");
  if (session.refusal() !== null) kill();

  const report = (line: string) => {
    const progress = parseReadout(line);
    if (!progress) return;
    const name = out ?? shownFileName(staging);
    onProgress({ ...progress, fileName: name === null ? null : sanitizeFileName(name) });
  };

  const done = (async (): Promise<Outcome> => {
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of child.stdout) {
      const lines = (pending + decoder.decode(chunk, { stream: true })).split(/[\r\n]+/);
      pending = lines.pop() ?? "";
      for (const line of lines) report(line);
    }
    const status = await child.exited;
    const refusal = session.refusal();
    if (status === 0 && refusal === null) {
      return { failure: null, signalled: false, cannotResume: false };
    }
    return {
      failure:
        refusal ??
        EXIT_REASONS[status] ??
        session.unreachable() ??
        `aria2 failed with status ${status}`,
      signalled: refusal === null && (status === EXIT_UNFINISHED || child.signalCode !== null),
      cannotResume: refusal === null && status === EXIT_CANNOT_RESUME,
    };
  })();

  return {
    done,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const forced = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
        await child.exited;
        clearTimeout(forced);
      }
      // The output is only reporting; a failure here must not fail the stop.
      const ended = await done.catch(() => null);
      session.close();
      return ended;
    },
  };
};

/** Runs `aria2c --version`, so a wrong path stops the server at start. */
const checkProgram = async (path: string): Promise<void> => {
  const child = Bun.spawn([path, "--version"], {
    stdio: ["ignore", "ignore", "ignore"],
    env: childEnvironment(),
  });
  if ((await child.exited) !== 0) throw new Error(`${path} does not run`);
};

const make = (options: Aria2Options, proxy: GuardProxy): DownloadEngine["Service"] => {
  /** Finished transfers whose note could not be written; forgotten on restart. */
  const unnoted = new Set<string>();

  /** A failed note must not fail the transfer, which would delete the bytes. */
  const noteComplete = (request: EngineRequest) => {
    try {
      markComplete(stagingDirectory(request.directory, request.jobId));
    } catch {
      unnoted.add(request.jobId);
      console.warn(`Could not note that job ${request.jobId} has downloaded`);
    }
  };

  /**
   * Runs one aria2 process to its end; interrupting stops it. Once aria2 has
   * exited cleanly the transfer is noted as complete, even if a pause arrived
   * while its exit was awaited: aria2 has removed its control file by then, so
   * without the note a resume would delete the only copy.
   */
  const attempt = (request: EngineRequest, onProgress: (progress: EngineProgress) => void) => {
    let noted = false;
    const note = (ended: { readonly failure: string | null } | null) => {
      if (ended?.failure !== null || noted) return;
      noted = true;
      noteComplete(request);
    };
    return Effect.acquireRelease(
      Effect.try({
        try: () => launch(options, proxy, request, onProgress),
        catch: () => new EngineError({ reason: "Could not start the download" }),
      }),
      (started) => Effect.promise(async () => note(await started.stop())),
    ).pipe(
      Effect.flatMap((running) => Effect.promise(() => running.done)),
      Effect.tap((ended) => Effect.sync(() => note(ended))),
    );
  };

  const discard = (request: EngineRequest) =>
    Effect.sync(() => {
      removeJobFiles(stagingDirectory(request.directory, request.jobId));
      unnoted.delete(request.jobId);
    });

  const transfer = (request: EngineRequest, note: Note) =>
    Stream.callback<EngineProgress, EngineError>(
      (queue) =>
        Effect.gen(function* () {
          // A pause cannot fall between the last byte and the note about it.
          const run = Effect.uninterruptibleMask((restore) =>
            restore(attempt(request, (progress) => Queue.offerUnsafe(queue, progress))),
          );
          let outcome = yield* run;
          if (outcome.cannotResume) {
            note("warning", "The server can't continue a partial file, so it starts over");
            yield* Effect.sync(() =>
              clearStaging(stagingDirectory(request.directory, request.jobId)),
            );
            outcome = yield* run;
          }
          if (outcome.failure === null) return yield* Queue.end(queue);
          // The server may be shutting down too: let it interrupt first, which
          // keeps the partial file, before this counts as a failed download.
          if (outcome.signalled) yield* Effect.sleep("2 seconds");
          return yield* new EngineError({ reason: outcome.failure });
        }),
      // Only the latest snapshot matters.
      { bufferSize: 1, strategy: "sliding" },
    );

  /** Moves the complete file into place. */
  const publish: DownloadEngine["Service"]["publish"] = (request, folderFor) =>
    Effect.try({
      try: () =>
        publishStaged(
          stagingDirectory(request.directory, request.jobId),
          request.directory,
          folderFor,
        ),
      catch: () => new EngineError({ reason: "Could not save the file to the download folder" }),
    });

  const completed = (request: EngineRequest) =>
    Effect.sync(
      () =>
        unnoted.has(request.jobId) ||
        isComplete(stagingDirectory(request.directory, request.jobId)),
    );

  return { download: transfer, completed, publish, discard };
};

/**
 * The aria2 engine over a guard proxy. Its program is run once first, so a
 * wrong path stops the server at start: without aria2 no direct link works.
 */
export const makeAria2Engine = (
  options: Aria2Options,
  proxy: GuardProxy,
): Effect.Effect<DownloadEngine["Service"]> =>
  Effect.gen(function* () {
    // aria2 runs inside the staging folder, so a relative path must not stay one.
    const aria2cPath = options.aria2cPath.includes("/")
      ? resolve(options.aria2cPath)
      : options.aria2cPath;
    yield* Effect.promise(() => checkProgram(aria2cPath));
    return make({ ...options, aria2cPath }, proxy);
  });

/** A guard proxy for the life of a Layer: closed, with its connections, when the Layer is. */
export const scopedGuardProxy = Effect.gen(function* () {
  const guard = yield* HostGuard;
  return yield* Effect.acquireRelease(
    Effect.promise(() => startGuardProxy(guard)),
    (started) => Effect.promise(() => started.close()),
  );
});

/** {@link DownloadEngine} over aria2 alone, with its SSRF guarding proxy. */
export const aria2EngineLayer = (
  options: Aria2Options,
): Layer.Layer<DownloadEngine, never, HostGuard> =>
  Layer.effect(
    DownloadEngine,
    Effect.flatMap(scopedGuardProxy, (proxy) => makeAria2Engine(options, proxy)),
  );
