import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
  spyOn,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { Layer } from "effect";

import { jobsLayerWith } from "../jobs/index.ts";
import type { Lookup } from "../jobs/hostGuard.ts";
import {
  cookie,
  CREATOR,
  memoryCategories,
  memoryRepository,
  memorySettings,
  request,
  startJobs,
} from "../jobs/testKit.testing.ts";
import { content, startFixture, startTrap } from "./fixture.testing.ts";

setDefaultTimeout(60_000);

/** `ARIA2C_PATH`, else `.tools/` in this folder or one above, else the system's. */
const findAria2c = (): string => {
  if (Bun.env["ARIA2C_PATH"]?.startsWith("/")) return Bun.env["ARIA2C_PATH"];
  for (let folder = import.meta.dir; folder !== dirname(folder); folder = dirname(folder)) {
    const path = join(folder, ".tools/aria2/aria2c");
    if (existsSync(path)) return path;
  }
  const installed = Bun.which("aria2c");
  if (installed) return installed;
  throw new Error("aria2c not found: run src/scripts/fetch-tools.sh");
};

const ARIA2C = findAria2c();
const SECRET = "test-secret-test-secret-test-secret";
const root = mkdtempSync(join(tmpdir(), "hoard-aria2-"));

let fixture: Awaited<ReturnType<typeof startFixture>>;
let trap: Awaited<ReturnType<typeof startTrap>>;

/** Fake names, so that hosts differ although all of them are this machine. */
const ALLOWED = ["a.test", "b.test", "sub.a.test", "xa.test"];
const lookup: Lookup = async (host) => {
  if ([...ALLOWED, "private.test"].includes(host)) return ["127.0.0.1"];
  throw new Error("ENOTFOUND");
};

/** Running aria2 processes that write under the test folder. */
const aria2Processes = () =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
        if (!command.includes(`--dir=${root}`)) return [];
        return [{ pid, command, environment: readFileSync(`/proc/${pid}/environ`, "utf8") }];
      } catch {
        return [];
      }
    });

const cookieFiles = () =>
  readdirSync(tmpdir()).filter((name) =>
    /^hoard-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(name),
  );

const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  fixture = await startFixture();
  trap = await startTrap();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  fixture.seen.length = 0;
  expect(aria2Processes()).toEqual([]);
});
afterAll(async () => {
  await fixture.close();
  await trap.close();
  rmSync(root, { recursive: true, force: true });
});

const setup = (options: { lookup?: Lookup; aria2cPath?: string; concurrency?: number } = {}) => {
  const downloadDir = mkdtempSync(join(root, "downloads-"));
  const repository = memoryRepository();
  const settings = memorySettings({
    simultaneousDownloads: options.concurrency ?? 3,
    // Where files go is the job core's to test; here they are looked for in one place.
    sortIntoFolders: false,
  });
  const start = () => {
    const jobs = startJobs(
      jobsLayerWith(
        {
          downloadDir,
          secret: SECRET,
          aria2cPath: options.aria2cPath ?? ARIA2C,
          // These jobs are all aria2's; yt-dlp is never run.
          ytdlp: {
            ytdlpPath: "/nonexistent/yt-dlp",
            ffmpegPath: "/nonexistent/ffmpeg",
            jsRuntime: null,
            cacheDir: join(downloadDir, ".cache"),
          },
          allowedHosts: ALLOWED,
        },
        { lookup: options.lookup ?? lookup, retryWaitSeconds: 0 },
      ).pipe(
        Layer.provide(repository.layer),
        Layer.provide(settings.layer),
        Layer.provide(memoryCategories().layer),
      ),
    );
    cleanups.push(jobs.dispose);
    return jobs;
  };
  const staging = (id: string) => join(downloadDir, ".hoard", "partial", id);
  const file = (name: string) => new Uint8Array(readFileSync(join(downloadDir, name)));
  return { downloadDir, repository, settings, start, staging, file };
};

const url = (path: string, host = "a.test") => `http://${host}:${fixture.port}${path}`;
const redirect = (to: string, host = "a.test") =>
  url(`/redirect?to=${encodeURIComponent(to)}`, host);

/** Adds a job and waits until it is finished. */
const download = async (
  jobs: ReturnType<ReturnType<typeof setup>["start"]>,
  address: string,
  extra: Parameters<typeof request>[1] = {},
) => {
  const job = await jobs.run((service) => service.create(request(address, extra), CREATOR));
  return jobs.until(job.id, (next) => next.state === "done" || next.state === "failed");
};

describe("aria2 downloads", () => {
  test("saves the file and sends referer and user agent", async () => {
    const { repository, start, staging, file } = setup();
    const job = await download(start(), url("/file/movie.mkv?size=100000"), {
      referer: "http://a.test/page",
      userAgent: "Mozilla/5.0 (test; rv:1)",
    });

    expect(job).toMatchObject({
      state: "done",
      fileName: "movie.mkv",
      sizeBytes: 100_000,
      doneBytes: 100_000,
      speedBps: 0,
      error: null,
    });
    expect(Bun.SHA256.hash(file("movie.mkv"), "hex")).toBe(
      Bun.SHA256.hash(content(100_000), "hex"),
    );
    expect(existsSync(staging(job.id))).toBe(false);
    expect(repository.records.get(job.id)?.cookies).toBeNull();
    expect(fixture.seen[0]?.headers).toMatchObject({
      referer: "http://a.test/",
      "user-agent": "Mozilla/5.0 (test; rv:1)",
    });
  });

  test("copies a large file intact over several connections", async () => {
    const size = 64 * 1024 * 1024;
    const { start, file } = setup();
    const job = await download(start(), url(`/file/big.bin?size=${size}`));
    expect(job.state).toBe("done");
    expect(Bun.SHA256.hash(file("big.bin"), "hex")).toBe(Bun.SHA256.hash(content(size), "hex"));
    expect(fixture.seen.length).toBeGreaterThan(1);
  });

  test("keeps the file when its finished note cannot be written", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { downloadDir, start, staging, file } = setup();
    // A file where the folder of notes belongs, so no note can be written.
    const notes = join(downloadDir, ".hoard", "finished");
    mkdirSync(join(downloadDir, ".hoard"), { recursive: true });
    writeFileSync(notes, "");
    const jobs = start();
    const created = await jobs.run((service) =>
      service.create(request(url("/file/a.bin?size=1000")), CREATOR),
    );

    await jobs.until(created.id, (next) => next.state === "paused");
    expect(readdirSync(staging(created.id))).toEqual(["a.bin"]);
    const requests = fixture.seen.length;

    rmSync(notes);
    await jobs.run((service) => service.resume(created.id));
    await jobs.until(created.id, (next) => next.state === "done");
    expect(file("a.bin").length).toBe(1000);
    expect(fixture.seen.length).toBe(requests);
    warn.mockRestore();
  });

  test("a pause while aria2 is exiting keeps the finished file", async () => {
    // An aria2 that ignores the stop signal, finishes, and exits cleanly.
    const fake = join(root, "fake-aria2c");
    writeFileSync(
      fake,
      '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\ntrap \'\' TERM\nprintf data > done.bin\nsleep 1\nexit 0\n',
    );
    chmodSync(fake, 0o755);
    const { downloadDir, start, staging, file } = setup({ aria2cPath: fake });
    const jobs = start();
    const created = await jobs.run((service) =>
      service.create(request(url("/file/a.bin?size=1000")), CREATOR),
    );
    while (!existsSync(join(staging(created.id), "done.bin"))) await Bun.sleep(10);

    await jobs.run((service) => service.pause(created.id));
    expect(existsSync(join(downloadDir, ".hoard", "finished", created.id))).toBe(true);

    await jobs.run((service) => service.resume(created.id));
    await jobs.until(created.id, (next) => next.state === "done");
    expect(file("done.bin")).toEqual(new TextEncoder().encode("data"));
  });

  test("accepts a relative path to aria2c", async () => {
    const { start } = setup({ aria2cPath: relative(process.cwd(), ARIA2C) });
    expect((await download(start(), url("/file/a.bin"))).state).toBe("done");
  });

  test("refuses to start with a wrong aria2c path", async () => {
    const { start } = setup({ aria2cPath: "/nonexistent/aria2c" });
    await expect(start().run((service) => service.list)).rejects.toThrow();
  });
});

describe("cookies", () => {
  const cookies = [
    cookie("a.test", "hostonly", "H"),
    cookie(".a.test", "domain", "D", { hostOnly: false }),
    cookie(".a.test", "secure", "S", { hostOnly: false, secure: true }),
    cookie("a.test", "expired", "E", { expirationDate: 1000 }),
    cookie("a.test", "lasting", "L", { expirationDate: 4_000_000_000.5 }),
    cookie("a.test", "scoped", "P", { path: "/elsewhere" }),
    cookie("b.test", "other", "B"),
  ];
  const sent = () =>
    fixture.seen.map(({ host, headers }) => [
      host.replace(/:\d+$/, ""),
      (headers.cookie ?? "").split(/;\s*/).filter(Boolean).sort(),
    ]);

  test("stay on their own domain across redirects to other hosts", async () => {
    const { start } = setup();
    const chain = redirect(
      redirect(
        redirect(redirect(url("/file/end.bin", "xa.test"), "xa.test"), "sub.a.test"),
        "b.test",
      ),
    );
    const job = await download(start(), chain, { cookies });

    expect(job.state).toBe("done");
    expect(sent()).toEqual([
      ["a.test", ["domain=D", "hostonly=H", "lasting=L"]],
      ["b.test", ["other=B"]],
      ["sub.a.test", ["domain=D"]],
      ["xa.test", []],
      ["xa.test", []],
    ]);
  });

  test("open a download that needs a login", async () => {
    const { start } = setup();
    const jobs = start();
    const address = url("/file/private.bin?login=session%3Dok");

    const refused = await download(jobs, address);
    expect(refused).toMatchObject({ state: "failed", error: "The server refused the login" });

    const allowed = await download(jobs, address, {
      cookies: [cookie("a.test", "session", "ok")],
    });
    expect(allowed.state).toBe("done");
  });

  test("never appear on a command line, in the environment or in a named file", async () => {
    const { start } = setup();
    const jobs = start();
    const job = await jobs.run((service) =>
      service.create(
        request(url("/file/slow.bin?size=2000000&rate=200000&token=url-token"), {
          cookies: [cookie("a.test", "session", "cookie-secret")],
          referer: "http://a.test/referer-token",
        }),
        CREATOR,
      ),
    );
    await jobs.until(job.id, (next) => next.doneBytes > 0);

    const [running, ...others] = aria2Processes();
    expect(others).toEqual([]);
    expect(running?.command).not.toMatch(/cookie-secret|url-token|referer-token/);
    expect(running?.environment).not.toContain(SECRET);
    expect(cookieFiles()).toEqual([]);
    await jobs.run((service) => service.remove(job.id, { deleteFile: false }));
  });
});

describe("https", () => {
  let secure: Awaited<ReturnType<typeof startFixture>>;
  /** aria2c that also trusts the throwaway certificate. */
  let trusting: string;

  beforeAll(async () => {
    const key = join(root, "key.pem");
    const cert = join(root, "cert.pem");
    const made = Bun.spawnSync(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=a.test",
        "-addext",
        "subjectAltName=DNS:a.test",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stderr: "ignore" },
    );
    if (made.exitCode !== 0) throw new Error("openssl could not make a certificate");
    secure = await startFixture({ key: readFileSync(key), cert: readFileSync(cert) });
    trusting = join(root, "aria2c-trusting");
    writeFileSync(trusting, `#!/bin/sh\nexec "${ARIA2C}" --ca-certificate="${cert}" "$@"\n`);
    chmodSync(trusting, 0o700);
  });
  afterAll(() => secure.close());

  const cookies = [
    cookie("a.test", "secure", "S", { secure: true }),
    cookie("a.test", "plain", "P"),
    cookie("b.test", "other", "B"),
  ];

  test("downloads through the tunnel and keeps secure cookies off http", async () => {
    const { start, file } = setup({ aria2cPath: trusting });
    const plain = url("/file/end.bin?size=5000");
    const address = `https://a.test:${secure.port}/redirect?to=${encodeURIComponent(plain)}`;
    const job = await download(start(), address, { cookies });

    expect(job.state).toBe("done");
    expect(Bun.SHA256.hash(file("end.bin"), "hex")).toBe(Bun.SHA256.hash(content(5000), "hex"));
    expect(secure.seen[0]?.headers.cookie?.split(/;\s*/).filter(Boolean).sort()).toEqual([
      "plain=P",
      "secure=S",
    ]);
    expect(fixture.seen[0]?.headers.cookie?.split(/;\s*/).filter(Boolean)).toEqual(["plain=P"]);
  });

  test("rejects a certificate for another name", async () => {
    const { start } = setup({ aria2cPath: trusting });
    const job = await download(start(), `https://b.test:${secure.port}/file/x.bin`);
    expect(job.state).toBe("failed");
    expect(secure.seen.filter((seen) => seen.host.startsWith("b.test"))).toEqual([]);
  });
});

describe("private addresses", () => {
  test.each([
    ["a name that resolves to loopback", () => `http://private.test:${trap.port}/x`],
    ["a loopback address", () => `http://127.0.0.1:${trap.port}/x`],
    ["a decimal loopback address", () => `http://2130706433:${trap.port}/x`],
    ["an IPv6 loopback address", () => `http://[::1]:${trap.port}/x`],
    ["an IPv4-mapped address", () => `http://[::ffff:127.0.0.1]:${trap.port}/x`],
    ["an ftp URL", () => `ftp://private.test:${trap.port}/x`],
    ["an sftp URL", () => `sftp://127.0.0.1:${trap.port}/x`],
  ])("a redirect to %s never connects", async (_, target) => {
    const { start, staging } = setup();
    const job = await download(start(), redirect(target()), {
      cookies: [cookie("a.test", "session", "ok")],
    });

    expect(job.state).toBe("failed");
    expect(job.error).toContain("private or local address");
    expect(trap.connections()).toBe(0);
    expect(existsSync(staging(job.id))).toBe(false);
  });

  test("a name that changes its address after the check is refused", async () => {
    let calls = 0;
    const rebinding: Lookup = async () => (calls++ < 2 ? ["93.184.216.34"] : ["127.0.0.1"]);
    const { start } = setup({ lookup: rebinding });
    const job = await download(start(), `http://rebind.test:${trap.port}/x`);

    expect(job.state).toBe("failed");
    expect(job.error).toContain("private or local address");
    // Asked again after the two public answers; a retry of aria2's asks once more.
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(trap.connections()).toBe(0);
  });
});

describe("files", () => {
  test("never overwrite an existing file or follow a link", async () => {
    const { downloadDir, start, file } = setup();
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "keep me");
    writeFileSync(join(downloadDir, "a.bin"), "mine");
    symlinkSync(outside, join(downloadDir, "a (1).bin"));
    mkdirSync(join(downloadDir, "a (2).bin"));
    const jobs = start();

    const [first, second] = await Promise.all([
      download(jobs, url("/file/a.bin?size=100")),
      download(jobs, url("/file/a.bin?size=200")),
    ]);

    expect([first.fileName, second.fileName].sort()).toEqual(["a (3).bin", "a (4).bin"]);
    expect(readFileSync(join(downloadDir, "a.bin"), "utf8")).toBe("mine");
    expect(readFileSync(outside, "utf8")).toBe("keep me");
    expect(file(first.fileName ?? "").length).toBe(100);
    expect(file(second.fileName ?? "").length).toBe(200);
  });

  test.each([
    ["the server's name", "/file/x.bin?cd=Episode%2001.mkv", {}, "Episode 01.mkv"],
    ["the client's name", "/file/x.bin?cd=server.mkv", { fileName: "mine.mkv" }, "mine.mkv"],
    ["a traversal in the client's name", "/file/x.bin", { fileName: "../../up.bin" }, "_.._up.bin"],
    ["a hidden name", "/file/x.bin?cd=.profile", {}, "profile"],
  ])("use %s", async (_, path, extra, expected) => {
    const { downloadDir, start } = setup();
    const job = await download(start(), url(path), extra);
    expect(job).toMatchObject({ state: "done", fileName: expected });
    expect(existsSync(join(downloadDir, expected))).toBe(true);
  });

  test.each([
    "/file/x.bin?cd=..%2F..%2Fescaped",
    "/file/x.bin?cd=%2E%2E",
    "/file/..%2F..%2Fescaped",
  ])("stay inside the download folder for %p", async (path) => {
    const { downloadDir, start } = setup();
    const before = readdirSync(root).sort();
    const job = await download(start(), url(path));

    expect(readdirSync(root).sort()).toEqual(before);
    if (job.state === "done") {
      expect(job.fileName).not.toContain("/");
      expect(existsSync(join(downloadDir, job.fileName ?? ""))).toBe(true);
    }
  });

  test("an unreachable host is named in the error", async () => {
    const closed = await startTrap();
    await closed.close();
    const { start } = setup();
    const job = await download(start(), `http://a.test:${closed.port}/x`);
    expect(job).toMatchObject({ state: "failed", error: "Could not connect to a.test" });
  });

  test("a failed download leaves nothing behind", async () => {
    const { downloadDir, repository, start } = setup();
    const job = await download(start(), url("/status/404"), {
      cookies: [cookie("a.test", "a", "b")],
    });
    expect(job).toMatchObject({ state: "failed", error: "The server has no such file" });
    expect(readdirSync(join(downloadDir, ".hoard", "partial"))).toEqual([]);
    expect(readdirSync(downloadDir)).toEqual([".hoard"]);
    expect(repository.records.get(job.id)?.cookies).toBeNull();
  });
});

describe("pause, restart and remove", () => {
  const SIZE = 3_000_000;
  const slow = (extra = "") => url(`/file/slow.bin?size=${SIZE}&rate=600000${extra}`);
  const ranges = () => fixture.seen.flatMap(({ headers }) => headers.range ?? []);

  /** Starts a slow download and waits until part of it has arrived. */
  const startSlow = async (options: ReturnType<typeof setup>, extra = "") => {
    const jobs = options.start();
    const job = await jobs.run((service) => service.create(request(slow(extra)), CREATOR));
    await jobs.until(job.id, (next) => next.doneBytes > 500_000);
    return { jobs, id: job.id };
  };

  test("reports size, progress and speed while downloading", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test);
    const job = await jobs.until(id, (next) => next.speedBps > 0);
    expect(job).toMatchObject({ state: "downloading", sizeBytes: SIZE, fileName: "slow.bin" });
    expect(job.doneBytes).toBeLessThan(SIZE);
    expect(existsSync(join(test.downloadDir, "slow.bin"))).toBe(false);
    await jobs.run((service) => service.remove(id, { deleteFile: false }));
  });

  test("pause keeps the partial file and resume continues it", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test);
    await jobs.run((service) => service.pause(id));

    expect(aria2Processes()).toEqual([]);
    expect(readdirSync(test.staging(id)).sort()).toEqual(["slow.bin", "slow.bin.aria2"]);
    expect(ranges()).toEqual([]);

    await jobs.run((service) => service.resume(id));
    await jobs.until(id, (next) => next.state === "done");
    expect(ranges()[0]).toMatch(/^bytes=[1-9]\d*-/);
    expect(Bun.SHA256.hash(test.file("slow.bin"), "hex")).toBe(
      Bun.SHA256.hash(content(SIZE), "hex"),
    );
  });

  test("a server without ranges starts over on resume", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test, "&norange=1");
    await jobs.run((service) => service.pause(id));
    await jobs.run((service) => service.resume(id));
    const job = await jobs.until(id, (next) => next.state === "done" || next.state === "failed");
    expect(job).toMatchObject({ state: "done", error: null, fileName: "slow.bin" });
    expect(Bun.SHA256.hash(test.file("slow.bin"), "hex")).toBe(
      Bun.SHA256.hash(content(SIZE), "hex"),
    );
  });

  test("a restart mid-download continues where it stopped", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test);
    await jobs.dispose();

    expect(aria2Processes()).toEqual([]);
    expect(test.repository.records.get(id)?.state).toBe("downloading");
    expect(existsSync(join(test.staging(id), "slow.bin.aria2"))).toBe(true);
    fixture.seen.length = 0;

    const after = test.start();
    await after.until(id, (next) => next.state === "done");
    expect(ranges()[0]).toMatch(/^bytes=[1-9]\d*-/);
    expect(Bun.SHA256.hash(test.file("slow.bin"), "hex")).toBe(
      Bun.SHA256.hash(content(SIZE), "hex"),
    );
  });

  test("remove deletes the partial file", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test);
    await jobs.run((service) => service.remove(id, { deleteFile: false }));
    expect(aria2Processes()).toEqual([]);
    expect(existsSync(test.staging(id))).toBe(false);
    expect(existsSync(join(test.downloadDir, "slow.bin"))).toBe(false);
  });

  test("the speed limit reaches aria2's command line, and applying it restarts aria2", async () => {
    const test = setup();
    test.settings.control.current = {
      ...test.settings.control.current,
      downloadSpeedLimit: 200_000,
    };
    const { jobs, id } = await startSlow(test);
    const limits = () =>
      aria2Processes().map(({ command }) => /--max-download-limit=(\d+)/.exec(command)?.[1]);
    expect(limits()).toEqual(["200000"]);

    test.settings.control.current = { ...test.settings.control.current, downloadSpeedLimit: null };
    expect(await jobs.run((service) => service.restartRunning("all"))).toBe(1);
    // The restart returns once the new aria2 is forked, not once it runs. The old one
    // has stopped by now, so it stores no more progress: bytes past this count can
    // only come from the new process, which is then running with its arguments.
    const stoppedAt = test.repository.records.get(id)?.doneBytes ?? 0;
    await jobs.until(id, (next) => next.doneBytes > stoppedAt);
    expect(limits()).toEqual([undefined]);
    await jobs.until(id, (next) => next.state === "done");
    // It continued its partial file rather than starting again.
    expect(ranges()[0]).toMatch(/^bytes=[1-9]\d*-/);
    expect(Bun.SHA256.hash(test.file("slow.bin"), "hex")).toBe(
      Bun.SHA256.hash(content(SIZE), "hex"),
    );
  });

  test("removing a running job stops aria2 and leaves no file behind", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test);
    const removed = await jobs.run((service) => service.remove(id, { deleteFile: true }));
    expect(removed).toEqual({ removed: true, file: "partial-deleted" });
    expect(aria2Processes()).toEqual([]);
    expect(existsSync(test.staging(id))).toBe(false);
    expect(readdirSync(test.downloadDir).filter((name) => name !== ".hoard")).toEqual([]);
    expect(existsSync(join(test.downloadDir, ".hoard", "finished", id))).toBe(false);
    expect(test.repository.records.has(id)).toBe(false);
  });

  test("removing a finished job deletes its file only when asked", async () => {
    const test = setup();
    const jobs = test.start();
    const kept = await download(jobs, url("/file/kept.bin?size=1000"));
    const deleted = await download(jobs, url("/file/deleted.bin?size=1000"));
    expect(await jobs.run((service) => service.remove(kept.id, { deleteFile: false }))).toEqual({
      removed: true,
      file: "kept",
    });
    expect(await jobs.run((service) => service.remove(deleted.id, { deleteFile: true }))).toEqual({
      removed: true,
      file: "deleted",
    });
    expect(readdirSync(test.downloadDir).sort()).toEqual([".hoard", "kept.bin"]);
  });

  test("an aria2 killed from outside fails the job and cleans up", async () => {
    const test = setup();
    const { jobs, id } = await startSlow(test);
    for (const { pid } of aria2Processes()) process.kill(Number(pid), "SIGKILL");
    const job = await jobs.until(id, (next) => next.state === "failed");
    expect(job.error).toStartWith("aria2 failed");
    expect(existsSync(test.staging(id))).toBe(false);
  });
});

describe("leftovers", () => {
  test("no cookie file stays in the temporary folder", () => {
    expect(cookieFiles()).toEqual([]);
  });
});
