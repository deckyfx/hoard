import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Subprocess } from "bun";

/** The repository root, found from this file so the script runs from any folder. */
export const REPO_ROOT = resolve(import.meta.dir, "../../..");

/** Keys, cookies and the server secret of this run, which nothing it prints may show. */
const secrets = new Set<string>();

/** Marks `text` as secret, so every later message shows it as `[redacted]`. */
export const hideSecret = (text: string): void => {
  if (text.length > 0) secrets.add(text);
};

/** `text` with every secret of this run replaced by `[redacted]`. */
export const redact = (text: string): string =>
  [...secrets].reduce((shown, secret) => shown.replaceAll(secret, "[redacted]"), text);

/** Prints a passed check. */
export const step = (text: string): void => console.log(`ok - ${redact(text)}`);

/** Prints a note that is not a check. */
export const note = (text: string): void => console.log(`   ${redact(text)}`);

/** Thrown for a failed check, so the run ends with a clear message. */
export class E2eFailure extends Error {}

/** Fails the run. The message is redacted, as it may quote the server's output. */
export const fail = (text: string): never => {
  throw new E2eFailure(redact(text));
};

/** Runs a repository script and fails if it does. */
const runScript = (name: string): void => {
  console.log(`building: bun run ${name}`);
  const result = Bun.spawnSync(["bun", "run", name], {
    cwd: REPO_ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) fail(`bun run ${name} failed`);
};

/** Paths of the two builds the test needs. */
export interface Builds {
  readonly executable: string;
  readonly extension: string;
}

/**
 * Makes sure both builds exist. With `rebuild` it runs them first; without,
 * a missing build stops the run at once with the command that makes it.
 */
export const requireBuilds = (rebuild: boolean): Builds => {
  if (rebuild) {
    runScript("build");
    runScript("build:extension");
  }
  const builds = {
    executable: join(REPO_ROOT, "dist/hoard"),
    extension: join(REPO_ROOT, "dist/extension"),
  };
  const missing = [
    existsSync(builds.executable) ? null : "dist/hoard (bun run build)",
    existsSync(join(builds.extension, "manifest.json"))
      ? null
      : "dist/extension (bun run build:extension)",
  ].filter((entry) => entry !== null);
  if (missing.length > 0) {
    fail(`missing ${missing.join(" and ")}. Build first, or run: bun run e2e --build`);
  }
  return builds;
};

/** A Chromium that can load an unpacked extension: `HOARD_E2E_CHROME`, else Playwright's cache. */
export const findChrome = (): string => {
  const fromEnv = Bun.env["HOARD_E2E_CHROME"];
  if (fromEnv) {
    if (!existsSync(fromEnv)) fail(`HOARD_E2E_CHROME does not exist: ${fromEnv}`);
    return fromEnv;
  }
  const cache = Bun.env["PLAYWRIGHT_BROWSERS_PATH"] ?? join(homedir(), ".cache/ms-playwright");
  const candidates = existsSync(cache)
    ? readdirSync(cache)
        .filter((entry) => /^chromium-\d+$/.test(entry))
        .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
        .map((entry) => join(cache, entry, "chrome-linux64/chrome"))
    : [];
  const found = candidates.find((path) => existsSync(path));
  return (
    found ??
    fail(
      "no Chromium found. Branded Chrome 137 and newer ignores --load-extension, so use " +
        "Chromium: run `bunx playwright-core install chromium`, or set HOARD_E2E_CHROME " +
        "to a Chromium executable.",
    )
  );
};

/** The aria2c to give Hoard: `ARIA2C_PATH`, else `.tools/aria2/aria2c`, else `aria2c` on the PATH. */
export const findAria2 = (): string => {
  const fromEnv = Bun.env["ARIA2C_PATH"];
  if (fromEnv) {
    if (!existsSync(fromEnv)) fail(`ARIA2C_PATH does not exist: ${fromEnv}`);
    return resolve(fromEnv);
  }
  const local = join(REPO_ROOT, ".tools/aria2/aria2c");
  if (existsSync(local)) return local;
  return (
    Bun.which("aria2c") ??
    fail("no aria2c found. Run src/scripts/fetch-tools.sh, or set ARIA2C_PATH.")
  );
};

/** yt-dlp, ffmpeg and QuickJS-NG for the streaming-site step, as `fetch-tools.sh` puts them in `.tools/`. */
export interface MediaTools {
  readonly ytdlp: string;
  readonly ffmpeg: string;
  readonly qjs: string;
}

/**
 * {@link MediaTools} from `.tools/` in the repository or a folder above it (a
 * worktree's tools may be the main checkout's); `null` when one is missing,
 * and that step is skipped.
 */
export const findMediaTools = (): MediaTools | null => {
  for (let folder = REPO_ROOT; folder !== dirname(folder); folder = dirname(folder)) {
    const tools = {
      ytdlp: join(folder, ".tools/yt-dlp/yt-dlp"),
      ffmpeg: join(folder, ".tools/ffmpeg/bin/ffmpeg"),
      qjs: join(folder, ".tools/quickjs/qjs"),
    };
    if (Object.values(tools).every((path) => existsSync(path))) return tools;
  }
  return null;
};

/**
 * Kills every yt-dlp whose command line names `folder`, the run's own fresh
 * temporary folder, with its process group: yt-dlp leads its own group, so
 * this also stops the ffmpeg or QuickJS it started. A download's and a
 * lookup's alike name it: both run with `--cache-dir` in the run's data folder,
 * where a lookup also keeps its own folder. Nothing outside this run matches.
 */
export const stopYtdlp = (folder: string): void => {
  const found = Bun.spawnSync(["pgrep", "-f", `yt-dlp.*${folder}`]).stdout.toString();
  for (const pid of found.split("\n").filter((line) => /^\d+$/.test(line))) {
    try {
      process.kill(-Number(pid), "SIGKILL");
    } catch {
      // Its group is gone already.
    }
  }
};

/** Asks the system for a port that is free right now. */
export const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port;
  void probe.stop(true);
  return port ?? fail("no free port");
};

/**
 * Whether an aria2c whose command line names `folder` is running. `folder` is
 * the run's own fresh temporary folder, so no other aria2c can match.
 */
export const aria2Running = (folder: string): boolean =>
  Bun.spawnSync(["pgrep", "-f", `aria2c.*${folder}`]).exitCode === 0;

/**
 * Waits until no aria2c of this run is left. Hoard starts aria2 in its own
 * process group with `--stop-with-process`, so a killed Hoard is not followed
 * at once: aria2 notices within about a second and stops itself.
 */
export const waitForAria2Exit = async (folder: string, timeoutMs = 10_000): Promise<boolean> => {
  for (let waited = 0; waited < timeoutMs; waited += 200) {
    if (!aria2Running(folder)) return true;
    await Bun.sleep(200);
  }
  return !aria2Running(folder);
};

/**
 * Kills, with SIGKILL, every aria2c whose command line names `folder`: only
 * this run's, as `folder` is its own fresh temporary folder. For cleanup when
 * {@link waitForAria2Exit} gave up.
 */
export const stopAria2 = (folder: string): void => {
  note("an aria2c of this run outlived Hoard; killing it");
  Bun.spawnSync(["pkill", "-KILL", "-f", `aria2c.*${folder}`]);
};

/** Whether `bytes` contains `text`. */
export const containsText = (bytes: Uint8Array, text: string): boolean =>
  Buffer.from(bytes).includes(text);

/**
 * The compiled Hoard executable, run from a folder that holds no source, with
 * its output captured. Only the process this class started is ever killed.
 */
export class HoardProcess {
  /** Everything the server wrote to stdout and stderr. */
  readonly log: string[] = [];
  private child: Subprocess<"ignore", "pipe", "pipe"> | null = null;

  constructor(
    private readonly executable: string,
    private readonly cwd: string,
    private readonly env: Record<string, string>,
    /** Base address, for example `http://127.0.0.1:3000`. */
    readonly address: string,
  ) {
    hideSecret(env["HOARD_SECRET"] ?? "");
  }

  /** The whole log as one string. */
  get output(): string {
    return this.log.join("");
  }

  /** Runs a `hoard key ...` command and returns what it printed. A created key is kept secret. */
  key(...args: string[]): string {
    const result = Bun.spawnSync([this.executable, "key", ...args], {
      cwd: this.cwd,
      env: this.env,
    });
    if (result.exitCode !== 0) fail(`hoard key ${args[0]} failed: ${result.stderr.toString()}`);
    const printed = result.stdout.toString().trim();
    if (args[0] === "create") hideSecret(printed);
    return printed;
  }

  /** Starts the server and waits until it answers its health check. */
  async start(): Promise<void> {
    const child = Bun.spawn([this.executable], {
      cwd: this.cwd,
      env: this.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.child = child;
    for (const stream of [child.stdout, child.stderr]) {
      void (async () => {
        for await (const chunk of stream) this.log.push(new TextDecoder().decode(chunk));
      })();
    }
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if ((await fetch(`${this.address}/api/health`)).ok) return;
      } catch {
        // Not listening yet.
      }
      await Bun.sleep(100);
    }
    fail(`server did not start: ${this.output}`);
  }

  /** Stops the server with SIGTERM, as a service manager would, and returns its exit code. */
  async stop(): Promise<number | null> {
    const child = this.child;
    if (!child) return null;
    child.kill("SIGTERM");
    const code = await child.exited;
    this.child = null;
    return code;
  }

  /** Kills the server if it is still running. For cleanup only. */
  kill(): void {
    this.child?.kill("SIGKILL");
    this.child = null;
  }
}
