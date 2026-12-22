/**
 * End-to-end test: extension -> compiled Hoard -> aria2 -> disk.
 *
 * A headless Chromium loads the built extension, which sends a download from a
 * login-protected fixture site to the compiled `dist/hoard`, which hands it to
 * aria2. The run starts with no `HOARD_SECRET` and sets the server up as a
 * person does (setup key, admin, key). It then covers cookie and referer
 * hand-over, pause, resume, a restart mid-download, a byte-for-byte match,
 * cancel, a refused 30 MB body without a key, key revocation closing a live
 * stream while the key's download still completes intact, and that no cookie
 * or key reaches the server log or the database.
 *
 * Run it with `bun run e2e`; add `--build` to build `dist/hoard` and
 * `dist/extension` first. Without it a missing build ends the run at once.
 * Needs a Chromium (`HOARD_E2E_CHROME`, else Playwright's cache) and an aria2c
 * (`ARIA2C_PATH`, else `.tools/aria2/aria2c`, else the PATH).
 *
 * This is a test harness, not production code: it spawns processes, binds
 * loopback ports and serves a fixture site. Everything lives in a fresh
 * temporary folder that is removed at the end; set `HOARD_E2E_KEEP=1` to keep it.
 * It is named `run.ts` so that `bun test` does not pick it up.
 */
import { Database } from "bun:sqlite";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page, type Worker } from "playwright-core";
import { LoginSite } from "./fixture.ts";
import {
  aria2Running,
  containsText,
  E2eFailure,
  fail,
  findAria2,
  findChrome,
  freePort,
  hideSecret,
  HoardProcess,
  note,
  redact,
  requireBuilds,
  step,
  stopAria2,
  type Builds,
  waitForAria2Exit,
} from "./harness.ts";

const FILE_BYTES = 24 * 1024 * 1024;
const FILE_PATH = "/files/report.bin";

/** What the test reads from the `jobs` table. */
interface JobRow {
  readonly state: string;
  readonly cookies: string | null;
}

/** The part of the manifest the test edits. */
interface Manifest {
  readonly host_permissions?: readonly string[];
}

/** A file of random bytes, so a shifted or repeated range is noticed. */
const randomFile = (size: number): Uint8Array => {
  const data = new Uint8Array(size);
  for (let at = 0; at < size; at += 65536) crypto.getRandomValues(data.subarray(at, at + 65536));
  return data;
};

/** The permission bits of a file. */
const modeOf = (path: string): number => statSync(path).mode & 0o777;

/** The admin the run makes through the setup page. */
const ADMIN = { username: "e2e-admin", password: `e2e-${crypto.randomUUID()}` } as const;

/**
 * Sets the server up as a person does on a first start: reads the setup key
 * from the data folder, sends a wrong one and then the right one with this
 * server's `Origin`, signs in, and makes the extension's key. Returns that key.
 */
const setUpAndMakeKey = async (
  address: string,
  dataDir: string,
  hoard: HoardProcess,
): Promise<string> => {
  const keyFile = join(dataDir, "setup-key");
  const secretFile = join(dataDir, "secret.key");
  for (const file of [keyFile, secretFile]) {
    if (!existsSync(file)) fail(`the first start did not make ${file}`);
    // File modes mean nothing on Windows, which Hoard does not run on.
    if (process.platform !== "win32" && modeOf(file) !== 0o600) {
      fail(`${file} is not readable by its owner alone`);
    }
  }
  hideSecret(readFileSync(secretFile, "utf8").trim());
  const setupKey = readFileSync(keyFile, "utf8").trim();
  hideSecret(setupKey);
  if (!hoard.output.includes(setupKey)) fail("the setup key was not logged at the first start");
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`${address}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: address, ...headers },
      body: JSON.stringify(body),
    });

  const status = await fetch(`${address}/api/auth`).then((r) => r.json());
  if (JSON.stringify(status) !== '{"adminConfigured":false}')
    fail("the server already has an admin");
  const wrong = await post("/api/setup", { setupKey: "not-the-key", ...ADMIN });
  if (wrong.status !== 403) fail(`a wrong setup key answered ${wrong.status}, not 403`);
  const foreign = await post(
    "/api/setup",
    { setupKey, ...ADMIN },
    { origin: "http://evil.example" },
  );
  if (foreign.status !== 403) fail(`a setup from another site answered ${foreign.status}`);
  const made = await post("/api/setup", { setupKey, ...ADMIN });
  if (made.status !== 200) fail(`setup answered ${made.status}`);
  const cookie = new Bun.CookieMap(made.headers.get("set-cookie") ?? "").get("hoard_session");
  if (!cookie) fail("setup set no session cookie");
  hideSecret(cookie ?? "");
  if (existsSync(keyFile)) fail("the setup key file is still there after setup");
  if ((await post("/api/setup", { setupKey, ...ADMIN })).status !== 409) {
    fail("a second setup was not refused with 409");
  }
  const session = { cookie: `hoard_session=${cookie}` };
  const me = await fetch(`${address}/api/me`, { headers: session }).then((r) => r.json());
  if (JSON.stringify(me) !== JSON.stringify({ kind: "admin", username: ADMIN.username })) {
    fail("the session from setup is not the new admin's");
  }
  const created = await post("/api/keys", { name: "e2e" }, session);
  if (created.status !== 200) fail(`making the extension key answered ${created.status}`);
  const key = ((await created.json()) as { secret: string }).secret;
  hideSecret(key);
  if (!key.startsWith("hk_")) fail("the new key is not a Hoard key");
  return key;
};

/** Opens the options page, connects to the server, and turns cookies on. */
const configureExtension = async (
  context: BrowserContext,
  base: string,
  address: string,
  key: string,
): Promise<void> => {
  const options = context.pages().find((page) => page.url().includes("/options/"));
  const page = options ?? (await context.newPage());
  if (!options) await page.goto(`${base}/options/index.html`);
  await page.getByRole("textbox", { name: "Server address" }).fill(address);
  await page.getByLabel("API key", { exact: true }).fill(key);
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.getByRole("status").filter({ hasText: 'Connected as key "e2e"' }).waitFor();
  await page.getByRole("checkbox", { name: /Send cookies/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("status").filter({ hasText: "Settings saved." }).waitFor();
};

/**
 * Fires the "Download with Hoard" context menu for a link, as a click would,
 * and returns the confirmation window it opens.
 */
const clickDownload = async (
  context: BrowserContext,
  worker: Worker,
  link: string,
  pageUrl: string,
): Promise<Page> => {
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  await worker.evaluate(
    async ({ link, pageUrl }) => {
      const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1/library*" });
      // `dispatch` exists on Chrome's events at run time but not in `@types/chrome`.
      const clicked = chrome.contextMenus.onClicked as typeof chrome.contextMenus.onClicked & {
        dispatch(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void;
      };
      clicked.dispatch(
        { menuItemId: "download-with-hoard", linkUrl: link, pageUrl, editable: false },
        tab,
      );
    },
    { link, pageUrl },
  );
  const popup = await opened;
  await popup.waitForLoadState();
  return popup;
};

/** Sizes of the partial files aria2 keeps for unfinished jobs, for the log. */
const partialSizes = async (downloads: string): Promise<string[]> => {
  const root = join(downloads, ".hoard/partial");
  if (!existsSync(root)) return [];
  const sizes: string[] = [];
  for (const job of readdirSync(root)) {
    for (const file of readdirSync(join(root, job))) {
      sizes.push(`${file} ${Bun.file(join(root, job, file)).size}`);
    }
  }
  return sizes;
};

/** Counts the unfinished jobs' folders, which must be empty after a cancel. */
const partialJobs = (downloads: string): string[] => {
  const root = join(downloads, ".hoard/partial");
  return existsSync(root) ? readdirSync(root) : [];
};

/** What the run needs from the machine, all checked before anything is started. */
interface Tools {
  readonly builds: Builds;
  readonly chrome: string;
  readonly aria2: string;
}

/** Runs every check. Throws on the first failure. */
const scenario = async (workdir: string, tools: Tools) => {
  const { builds } = tools;
  const downloads = join(workdir, "downloads");
  const databasePath = join(workdir, "data/hoard.db");
  const cwd = join(workdir, "cwd");
  mkdirSync(cwd);

  const data = randomFile(FILE_BYTES);
  const site = new LoginSite(data);
  hideSecret(site.cookieValue);
  const siteUrl = await site.start();

  const port = freePort();
  const address = `http://127.0.0.1:${port}`;
  // Copied next to the working folder, so the run needs nothing from the source tree.
  const executable = join(workdir, "hoard");
  cpSync(builds.executable, executable);
  const hoard = new HoardProcess(
    executable,
    cwd,
    {
      PATH: Bun.env["PATH"] ?? "",
      HOME: Bun.env["HOME"] ?? workdir,
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: String(port),
      DOWNLOAD_DIR: downloads,
      DATABASE_PATH: databasePath,
      ARIA2C_PATH: tools.aria2,
      ALLOWED_HOSTS: "127.0.0.1",
    },
    address,
  );
  const jobs = (): JobRow[] => {
    const database = new Database(databasePath, { readonly: true });
    try {
      return database.query<JobRow, []>("select state, cookies from jobs").all();
    } finally {
      database.close();
    }
  };

  let context: BrowserContext | undefined;
  try {
    // No HOARD_SECRET and no key made beforehand: a first start has nothing to prepare.
    await hoard.start();
    step("compiled server is up on an empty folder, with no HOARD_SECRET");
    const dataDir = join(workdir, "data");
    const key = await setUpAndMakeKey(address, dataDir, hoard);
    step("first-run setup: setup key, wrong key and foreign origin refused, admin made, key made");
    if (!(await (await fetch(`${address}/`)).text()).includes("<title>Hoard</title>")) {
      fail("the web page is not served");
    }
    step("web page is served from the executable");

    // The extension is only allowed the hosts the test needs, so copy it with
    // all hosts granted instead of answering Chrome's permission prompt.
    const extension = join(workdir, "extension");
    cpSync(builds.extension, extension, { recursive: true });
    const manifestPath = join(extension, "manifest.json");
    const manifest: Manifest = await Bun.file(manifestPath).json();
    await Bun.write(
      manifestPath,
      JSON.stringify({ ...manifest, host_permissions: ["http://*/*", "https://*/*"] }),
    );
    // Playwright's own headless mode cannot load extensions; the new headless
    // mode can, hence `headless: false` plus the flag.
    context = await chromium.launchPersistentContext(join(workdir, "profile"), {
      executablePath: tools.chrome,
      headless: false,
      viewport: null,
      args: [
        "--headless=new",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker", { timeout: 10_000 }));
    const base = `chrome-extension://${new URL(worker.url()).host}`;
    await configureExtension(context, base, address, key);
    step("extension connected to the real server");

    const library = await context.newPage();
    await library.goto(`${siteUrl}/library`);
    const link = `${siteUrl}${FILE_PATH}`;
    let popup = await clickDownload(context, worker, link, `${siteUrl}/library`);
    await popup.getByRole("textbox", { name: "File name" }).waitFor();
    await popup.getByRole("button", { name: "Download" }).click();
    const status = (window: Page) => window.getByRole("status");
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    const progress = async (window: Page) =>
      (await window.locator("section p span").allTextContents()).join(" | ");
    const first = await progress(popup);
    await popup.waitForTimeout(3000);
    const second = await progress(popup);
    note(`progress: ${first} -> ${second}`);
    if (first === second) fail("the window shows no live progress");
    const fileRequests = () => site.seen.filter((request) => request.path.startsWith("/files/"));
    if (fileRequests().length === 0 || fileRequests().some((request) => !request.authorised)) {
      fail(`requests without cookie or referer: ${JSON.stringify(site.seen)}`);
    }
    step("downloading behind the login with cookie and referer");

    await popup.getByRole("button", { name: "Pause" }).click();
    await status(popup).filter({ hasText: "Paused" }).waitFor();
    await popup.waitForTimeout(1500);
    const beforeResume = site.seen.length;
    await popup.waitForTimeout(1500);
    if (site.seen.length !== beforeResume) fail("the site was asked for data while paused");
    note(`partial after pause: ${(await partialSizes(downloads)).join(", ")}`);
    step("pause stops the transfer");

    await popup.getByRole("button", { name: "Resume" }).click();
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    await popup.waitForTimeout(3000);
    const resumed = site.seen.slice(beforeResume);
    if (!resumed.some((request) => request.range && !request.range.startsWith("bytes=0-"))) {
      fail(`resume did not use a range: ${JSON.stringify(resumed)}`);
    }
    step("resume continues from the partial file");

    const exitCode = await hoard.stop();
    note(`server exit code: ${exitCode}`);
    if (aria2Running(workdir)) fail("aria2c survived the server");
    note(
      `state while stopped: ${jobs()
        .map((row) => row.state)
        .join(",")}`,
    );
    for (const file of [databasePath, `${databasePath}-wal`]) {
      if (existsSync(file) && containsText(await Bun.file(file).bytes(), site.cookieValue)) {
        fail(`plaintext cookie in ${file}`);
      }
    }
    // Counted after the stop, so only the restarted server's requests are checked.
    const beforeRestart = site.seen.length;
    const secretBefore = readFileSync(join(dataDir, "secret.key"), "utf8");
    await hoard.start();
    if (readFileSync(join(dataDir, "secret.key"), "utf8") !== secretBefore) {
      fail("the restart replaced the secret");
    }
    if (existsSync(join(dataDir, "setup-key"))) fail("the restart issued a setup key again");
    await popup.reload();
    await status(popup)
      .filter({ hasText: /Downloading|Done|Finished/ })
      .waitFor({ timeout: 20_000 });
    step("restart mid-download: job resumes");
    await status(popup)
      .filter({ hasText: /Done|Finished|Complete/ })
      .waitFor({ timeout: 120_000 });
    note(`final window status: ${await status(popup).textContent()}`);
    if (!site.seen.slice(beforeRestart).some((r) => r.range && !r.range.startsWith("bytes=0-"))) {
      fail("the restart did not use a range");
    }
    const saved = await Bun.file(join(downloads, "report.bin")).bytes();
    if (Bun.hash(saved) !== Bun.hash(data)) fail(`the file differs (${saved.length} bytes)`);
    step("finished file matches the source byte for byte");
    const [row] = jobs();
    note(
      `stored cookies after done: ${row?.cookies === null ? "none" : "kept"} | state: ${row?.state}`,
    );
    if (row?.cookies !== null) fail("cookies kept after the job was done");
    await popup.close();

    popup = await clickDownload(context, worker, link, `${siteUrl}/library`);
    await popup.getByRole("button", { name: "Download" }).click();
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    await popup.waitForTimeout(2000);
    await popup.getByRole("button", { name: "Cancel" }).click();
    await status(popup).filter({ hasText: "Cancelled" }).waitFor();
    await popup.waitForTimeout(1000);
    const left = partialJobs(downloads);
    note(`download folder: ${readdirSync(downloads).join(", ")} | partial: ${left.join(", ")}`);
    if (left.length > 0) fail("partial files left after cancel");
    step("cancel removes partial files");

    const post = (body: BodyInit) =>
      fetch(`${address}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
    const huge = await post(new Uint8Array(30 * 1024 * 1024).fill(32)).then(
      (response) => response.status,
      (error: Error & { code?: string }) => error.code ?? error.message,
    );
    note(`30 MB body without a key: ${huge}`);
    if (huge !== 413) fail(`a 30 MB body without a key answered ${huge}, not 413`);
    const small = await post('{"x":1}');
    if (small.status !== 401) fail(`a small POST without a key answered ${small.status}`);
    step("requests without a key are turned away before their body is read");

    const temp = hoard.key("create", "temp");
    const authorization = `Bearer ${temp}`;
    // A job the site lets through, then paused: a failed or finished job would
    // end its stream by itself and prove nothing about the revocation.
    const session = {
      domain: "127.0.0.1",
      path: "/",
      name: "session",
      value: site.cookieValue,
      secure: false,
      httpOnly: true,
      hostOnly: true,
    };
    const created = await fetch(`${address}/api/jobs`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({
        url: link,
        fileName: "revoke.bin",
        tags: [],
        referer: `${siteUrl}/`,
        cookies: [session],
      }),
    });
    if (!created.ok) fail(`adding a job with the temporary key answered ${created.status}`);
    const added: { id: string } = await created.json();
    await Bun.sleep(1500);
    const paused = await fetch(`${address}/api/jobs/${added.id}/pause`, {
      method: "POST",
      headers: { authorization },
    });
    const pausedJob: { state: string } = await paused.json();
    if (pausedJob.state !== "paused") fail(`the temporary job is ${pausedJob.state}, not paused`);
    const events = await fetch(`${address}/api/jobs/${added.id}/events`, {
      headers: { authorization },
    });
    // An error answer also has a body that ends, so only a live stream counts.
    const type = events.headers.get("content-type") ?? "";
    if (events.status !== 200 || !type.startsWith("text/event-stream")) {
      fail(`the event stream answered ${events.status} ${type}`);
    }
    const stream = events.body?.getReader() ?? fail("the event stream has no body");
    if ((await stream.read()).done) fail("the event stream sent nothing");
    // Keep reading for the whole second: a frame can arrive in several chunks, and
    // the stream must not end before the key is revoked.
    let pending = stream.read();
    for (const until = Date.now() + 1000; Date.now() < until;) {
      const read = await Promise.race([pending, Bun.sleep(until - Date.now()).then(() => null)]);
      if (read === null) break;
      if (read.done) fail("the event stream closed before the key was revoked");
      pending = stream.read();
    }
    hoard.key("revoke", "temp");
    const ended = await Promise.race([
      (async () => {
        while (!(await pending).done) pending = stream.read();
        return true;
      })(),
      Bun.sleep(12_000).then(() => false),
    ]);
    if (!ended) fail("the stream stayed open after the key was revoked");
    step("revoking a key from the command line closes its open stream");

    // The job outlives its key: another key resumes it and watches it finish.
    const revived = await fetch(`${address}/api/jobs/${added.id}/resume`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
    });
    if (!revived.ok) fail(`resuming the revoked key's job answered ${revived.status}`);
    step("another key resumes the revoked key's paused job");
    type Finished = { state: string; fileName: string | null; createdBy: string | null };
    let finished: Finished | undefined;
    for (let waited = 0; waited < 120_000; waited += 500) {
      const response = await fetch(`${address}/api/jobs/${added.id}`, {
        headers: { authorization: `Bearer ${key}` },
      });
      finished = await response.json();
      // Any unfinished state (queued, resolving, downloading, post-processing) keeps waiting.
      if (
        finished?.state === "done" ||
        finished?.state === "failed" ||
        finished?.state === "cancelled"
      )
        break;
      await Bun.sleep(500);
    }
    note(
      `revoked key's job: ${finished?.state} as ${finished?.fileName} by ${finished?.createdBy}`,
    );
    if (finished?.state !== "done" || !finished.fileName) {
      fail(`the revoked key's job ended as ${finished?.state}`);
    }
    if (finished?.createdBy !== "temp") fail("the job does not name the key that added it");
    const again = await Bun.file(join(downloads, finished?.fileName ?? "")).bytes();
    if (Bun.hash(again) !== Bun.hash(data)) fail(`the file differs (${again.length} bytes)`);
    step("the revoked key's download still completes and matches byte for byte");

    const secret = readFileSync(join(dataDir, "secret.key"), "utf8").trim();
    for (const secretText of [site.cookieValue, key, temp, secret, ADMIN.password]) {
      if (hoard.output.includes(secretText)) fail("a cookie or key is in the server log");
    }
    step("no cookie or key in the server log");
    note(`server log: ${hoard.output.trim()}`);
  } catch (error) {
    // Redacted before it is cut, so no secret is left half shown.
    note(`server log (tail): ${redact(hoard.output).slice(-2000)}`);
    note(`fixture saw: ${JSON.stringify(site.seen.slice(-8))}`);
    throw error;
  } finally {
    await context?.close().catch(() => undefined);
    hoard.kill();
    // The folder is removed next, so wait for the aria2 that the killed Hoard leaves behind.
    if (!(await waitForAria2Exit(workdir))) stopAria2(workdir);
    await site.close();
  }
};

/** Checks the prerequisites, runs the scenario in a fresh temporary folder, and cleans up. */
const main = async (): Promise<void> => {
  let workdir: string | undefined;
  try {
    const tools = {
      builds: requireBuilds(Bun.argv.includes("--build")),
      chrome: findChrome(),
      aria2: findAria2(),
    };
    workdir = mkdtempSync(join(tmpdir(), "hoard-e2e-"));
    await scenario(workdir, tools);
    console.log("e2e passed");
  } catch (error) {
    console.error(
      `not ok - ${redact(error instanceof E2eFailure ? error.message : String(error))}`,
    );
    process.exitCode = 1;
  } finally {
    if (workdir && Bun.env["HOARD_E2E_KEEP"]) console.log(`kept ${workdir}`);
    else if (workdir) rmSync(workdir, { recursive: true, force: true });
  }
};

await main();
// Nothing the run started may keep it alive after the result is printed.
process.exit();
