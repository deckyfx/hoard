import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Effect, Layer } from "effect";

import { Tools } from "../ports/Tools.ts";
import { checkCompanions } from "./companions.ts";
import { type ToolLocations, toolLocation } from "./paths.ts";
import { toolsLayer } from "./service.ts";
import { ARIA2, FFMPEG, QUICKJS, type ToolSpec, YTDLP } from "./specs.ts";
import { memorySettings } from "../jobs/testKit.testing.ts";
import { located } from "./tools.testing.ts";
import { probeVersion } from "./version.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-tools-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A shell script at `name` in the test folder, made executable. */
const script = (name: string, body: string): string => {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

/**
 * A real program for the tests that need one: its variable when absolute,
 * else `.tools/<inTools>` in this folder or one above (`src/scripts/fetch-tools.sh`
 * puts them there), else the `PATH`'s; `null` when there is none, and the test skips.
 */
const findReal = (variable: string, inTools: string, onPath: string): string | null => {
  if (Bun.env[variable]?.startsWith("/")) return Bun.env[variable];
  for (let folder = import.meta.dir; folder !== dirname(folder); folder = dirname(folder)) {
    const path = join(folder, ".tools", inTools);
    if (existsSync(path)) return path;
  }
  return Bun.which(onPath);
};

/** Real output of `ffmpeg -version`, from a BtbN/FFmpeg-Builds shared autobuild, first lines only. */
const FFMPEG_OUTPUT =
  "ffmpeg version N-130592-g2f9b44c128-20261223 Copyright (c) 2000-2026 the FFmpeg developers\n" +
  "built with gcc 16.2.0 (crosstool-NG 1.29.0.36_fbb6372)\n" +
  "configuration: --prefix=/ffbuild/prefix --pkg-config-flags=--static\n";

/** Real output of `ffprobe -version` from the same build: the same version, another name. */
const FFPROBE_OUTPUT =
  "ffprobe version N-130592-g2f9b44c128-20261223 Copyright (c) 2007-2026 the FFmpeg developers\n";

describe("aria2's version line", () => {
  test("is read from the first line", () => {
    expect(ARIA2.parseVersion("aria2 version 1.37.0\nCopyright (C) 2006, 2019\n")).toBe("1.37.0");
    expect(ARIA2.parseVersion("aria2 version 1.36.0\r\n")).toBe("1.36.0");
  });

  test("is not found anywhere else, nor in something like it", () => {
    for (const output of [
      "",
      "Copyright\naria2 version 1.37.0",
      "aria2 version",
      "aria2 version one",
      "aria2c version 1.37.0",
      "aria2 version 1.37.0 extra",
    ]) {
      expect([output, ARIA2.parseVersion(output)]).toEqual([output, null]);
    }
  });
});

describe("yt-dlp's version line", () => {
  test("is the whole first line: a date, with the build time on nightly builds", () => {
    // Real `yt-dlp --version` of the nightly build, then stable ones.
    expect(YTDLP.parseVersion("2026.12.22.232701\n")).toBe("2026.12.22.232701");
    expect(YTDLP.parseVersion("2024.08.06\n")).toBe("2024.08.06");
    expect(YTDLP.parseVersion("2024.07.25.1\r\n")).toBe("2024.07.25.1");
  });

  test("is nothing else", () => {
    for (const output of [
      "",
      "yt-dlp 2026.12.22.232701",
      "2026.12.22.232701 extra",
      "26.12.22",
      "2026.1.2",
      "Usage: yt-dlp [OPTIONS] URL [URL...]",
      "\n2026.12.22.232701",
    ]) {
      expect([output, YTDLP.parseVersion(output)]).toEqual([output, null]);
    }
  });
});

describe("ffmpeg's version line", () => {
  test("is the token after `ffmpeg version` on the first line", () => {
    expect(FFMPEG.parseVersion(FFMPEG_OUTPUT)).toBe("N-130592-g2f9b44c128-20261223");
    expect(
      FFMPEG.parseVersion(
        "ffmpeg version 7.1.1-1+b1 Copyright (c) 2000-2025 the FFmpeg developers",
      ),
    ).toBe("7.1.1-1+b1");
    expect(FFMPEG.parseVersion("ffmpeg version 7.1")).toBe("7.1");
  });

  test("is not read from ffprobe, another line or something like it", () => {
    for (const output of [
      "",
      FFPROBE_OUTPUT,
      `built with gcc 16.2.0\n${FFMPEG_OUTPUT}`,
      "ffmpeg version",
      "ffmpeg version ",
      "ffmpegversion N-1",
      "avconv version 12",
    ]) {
      expect([output, FFMPEG.parseVersion(output)]).toEqual([output, null]);
    }
  });
});

describe("QuickJS-NG's version line", () => {
  test("is the whole first line", () => {
    // Real `qjs --version` of QuickJS-NG 0.19.0.
    expect(QUICKJS.parseVersion("0.19.0\n")).toBe("0.19.0");
  });

  test("is nothing else, such as the help of a qjs without --version", () => {
    for (const output of [
      "",
      "v0.19.0",
      "0.19",
      "0.19.0-dev",
      "QuickJS-ng version 0.10.1\nusage: qjs [options] [file [args]]",
      "QuickJS version 2025-04-26",
    ]) {
      expect([output, QUICKJS.parseVersion(output)]).toEqual([output, null]);
    }
  });
});

describe("a version command", () => {
  test("that prints the version is ok", async () => {
    const path = script("ok", 'echo "aria2 version 1.37.0"; echo "Copyright"');
    expect(await probeVersion(ARIA2, path)).toEqual({ status: "ok", version: "1.37.0" });
  });

  test("of a program that is not there is missing, with where it was looked for", async () => {
    expect(await probeVersion(ARIA2, join(root, "nothing-here"))).toEqual({
      status: "missing",
      reason: `Nothing found at ${join(root, "nothing-here")}.`,
    });
    expect(await probeVersion(ARIA2, "hoard-no-such-program")).toEqual({
      status: "missing",
      reason: "hoard-no-such-program is not on the PATH.",
    });
  });

  test("of a program on the PATH whose interpreter is missing is broken, not missing", async () => {
    const bin = join(root, "path-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "hoard-no-interpreter"), "#!/hoard/no-such-interpreter\n");
    chmodSync(join(bin, "hoard-no-interpreter"), 0o755);
    const before = Bun.env["PATH"];
    Bun.env["PATH"] = `${bin}:${before ?? ""}`;
    try {
      expect(await probeVersion(ARIA2, "hoard-no-interpreter")).toEqual({
        status: "broken",
        reason: "hoard-no-interpreter could not be started: its interpreter or loader is missing.",
      });
    } finally {
      Bun.env["PATH"] = before;
    }
  });

  test("that prints something else is broken, quoting the first line", async () => {
    const path = script("other", 'printf "curl 8.0\\033[1m\\nmore\\n"');
    expect(await probeVersion(ARIA2, path)).toEqual({
      status: "broken",
      reason: `${path} printed an unrecognised version: "curl 8.0 [1m".`,
    });
    const silent = script("silent", "exit 0");
    expect(await probeVersion(ARIA2, silent)).toEqual({
      status: "broken",
      reason: `${silent} printed no version.`,
    });
  });

  test("that fails, cannot start or takes too long is broken", async () => {
    const failing = script("failing", 'echo "aria2 version 1.37.0"; exit 3');
    expect(await probeVersion(ARIA2, failing)).toEqual({
      status: "broken",
      reason: `${failing} exited with status 3.`,
    });

    const plain = join(root, "not-executable");
    writeFileSync(plain, "aria2 version 1.37.0\n");
    expect(await probeVersion(ARIA2, plain)).toEqual({
      status: "broken",
      reason: `${plain} could not be started: permission denied.`,
    });

    const slow = script("slow", "exec sleep 30");
    const started = performance.now();
    expect(await probeVersion(ARIA2, slow, 200)).toEqual({
      status: "broken",
      reason: `${slow} did not answer within 0.2 seconds.`,
    });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("runs the program with the environment downloads get, certificate settings included", async () => {
    const saved = Bun.env["SSL_CERT_FILE"];
    Bun.env["SSL_CERT_FILE"] = "/etc/hoard-test/ca.pem";
    try {
      // A launcher that answers only when it is given its certificate setting.
      const picky = script(
        "picky",
        '[ "$SSL_CERT_FILE" = /etc/hoard-test/ca.pem ] || exit 4; echo "aria2 version 1.37.0"',
      );
      expect(await probeVersion(ARIA2, picky)).toEqual({ status: "ok", version: "1.37.0" });
    } finally {
      if (saved === undefined) delete Bun.env["SSL_CERT_FILE"];
      else Bun.env["SSL_CERT_FILE"] = saved;
    }
  });

  test("gives up on time when the program exits and leaves its output held open, and stops what it left", async () => {
    // A wrapper that answers, then leaves a background child holding its output.
    const pidFile = join(root, "holder.pid");
    const wrapper = script(
      "holder",
      `echo "aria2 version 1.37.0"; sleep 30 & echo $! > "${pidFile}"; exit 0`,
    );
    const started = performance.now();
    expect(await probeVersion(ARIA2, wrapper, 300)).toEqual({
      status: "broken",
      reason: `${wrapper} did not answer within 0.3 seconds.`,
    });
    expect(performance.now() - started).toBeLessThan(5_000);

    // The background child is stopped too, not left running.
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    // A killed child may stay a zombie until something reaps it, as in a
    // container without an init; Linux shows that state in /proc, as "Z".
    const alive = () => {
      try {
        process.kill(pid, 0);
      } catch {
        return false;
      }
      if (!existsSync("/proc")) return true;
      try {
        const state = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "")[0];
        return state !== "Z";
      } catch {
        // Reaped between the two looks: gone.
        return false;
      }
    };
    for (let tries = 0; tries < 50 && alive(); tries += 1) await Bun.sleep(20);
    expect(alive()).toBe(false);
  });

  const real = [
    {
      spec: ARIA2,
      path: findReal("ARIA2C_PATH", "aria2/aria2c", "aria2c"),
      shape: /^\d+\.\d+\.\d+$/,
    },
    {
      spec: YTDLP,
      path: findReal("YTDLP_PATH", "yt-dlp/yt-dlp", "yt-dlp"),
      shape: /^\d{4}\.\d{2}\.\d{2}/,
    },
    {
      spec: FFMPEG,
      // FFMPEG_PATH may name the folder: the program in it, as the server finds it.
      path: ((found) => (found === null ? null : toolLocation(FFMPEG, found, "").path))(
        findReal("FFMPEG_PATH", "ffmpeg/bin/ffmpeg", "ffmpeg"),
      ),
      shape: /^\S+$/,
    },
    { spec: QUICKJS, path: findReal("QJS_PATH", "quickjs/qjs", "qjs"), shape: /^\d+\.\d+\.\d+$/ },
  ];
  for (const { spec, path, shape } of real) {
    test.skipIf(path === null)(`of the real ${spec.program} is ok`, async () => {
      const probe = await probeVersion(spec, path ?? "");
      expect(probe.status).toBe("ok");
      expect(probe.status === "ok" ? probe.version : "").toMatch(shape);
      expect(await checkCompanions(spec, path ?? "")).toBeNull();
    });
  }
});

describe("ffprobe beside ffmpeg", () => {
  test("is needed: missing, a folder, not executable, not starting, then there", async () => {
    const folder = join(root, "ffmpeg-only");
    mkdirSync(folder);
    const ffmpeg = script("ffmpeg-only/ffmpeg", `printf '${FFMPEG_OUTPUT}'`);
    expect(await probeVersion(FFMPEG, ffmpeg)).toEqual({
      status: "ok",
      version: "N-130592-g2f9b44c128-20261223",
    });
    const ffprobe = join(folder, "ffprobe");
    expect(await checkCompanions(FFMPEG, ffmpeg)).toEqual({
      status: "missing",
      reason: `ffprobe was not found beside ffmpeg: nothing at ${ffprobe}.`,
    });

    // A folder may have the execute bit; it is still not a program.
    mkdirSync(ffprobe, { mode: 0o755 });
    expect(await checkCompanions(FFMPEG, ffmpeg)).toEqual({
      status: "broken",
      reason: `${ffprobe} is not a file.`,
    });
    rmSync(ffprobe, { recursive: true });

    writeFileSync(ffprobe, "");
    expect(await checkCompanions(FFMPEG, ffmpeg)).toEqual({
      status: "broken",
      reason: `${ffprobe} could not be started: permission denied.`,
    });

    // Executable, but its interpreter is not there: it does not start.
    writeFileSync(ffprobe, "#!/hoard/no-such-interpreter\n");
    chmodSync(ffprobe, 0o755);
    expect(await checkCompanions(FFMPEG, ffmpeg)).toEqual({
      status: "broken",
      reason: `${ffprobe} could not be started: its interpreter or loader is missing.`,
    });

    script("ffmpeg-only/ffprobe", "exit 1");
    expect(await checkCompanions(FFMPEG, ffmpeg)).toEqual({
      status: "broken",
      reason: `${ffprobe} exited with status 1.`,
    });

    script("ffmpeg-only/ffprobe", `printf '${FFPROBE_OUTPUT}'`);
    expect(await checkCompanions(FFMPEG, ffmpeg)).toBeNull();
  });

  test("is not asked of the others, nor of an ffmpeg that is not there", async () => {
    expect(await checkCompanions(QUICKJS, join(root, "nothing-here"))).toBeNull();
    expect(await checkCompanions(FFMPEG, "hoard-no-such-program")).toBeNull();
  });

  test("missing makes the Tools page list ffmpeg as missing, with the reason", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    mkdirSync(join(root, "lone-ffmpeg"));
    const ffmpeg = script("lone-ffmpeg/ffmpeg", `printf '${FFMPEG_OUTPUT}'`);
    const ok = script("lone-ok", "echo 0.19.0");
    const listed = await Effect.runPromise(
      Tools.use((tools) => tools.list).pipe(
        Effect.provide(
          layerAt(everyAt({ aria2: ok, ytdlp: ok, ffmpeg, quickjs: ok }, "image"), [
            FFMPEG,
            QUICKJS,
          ]),
        ),
      ),
    );
    expect(listed.map((tool) => [tool.id, tool.status, tool.version, tool.reason])).toEqual([
      [
        "ffmpeg",
        "missing",
        null,
        `ffprobe was not found beside ffmpeg: nothing at ${join(root, "lone-ffmpeg", "ffprobe")}.`,
      ],
      ["quickjs", "ok", "0.19.0", null],
    ]);
    warn.mockRestore();
  });
});

/** Every program at `path` with `source`, without a release, for {@link toolsLayer}. */
const everyAt = (
  paths: Readonly<Record<Exclude<keyof ToolLocations, "deno">, string>>,
  source: "image" | "env",
): ToolLocations => ({
  aria2: located(paths.aria2, source, null),
  ytdlp: located(paths.ytdlp, source, null),
  ffmpeg: located(paths.ffmpeg, source, null),
  quickjs: located(paths.quickjs, source, null),
  deno: { ...located(join(root, "no-deno"), "data", null), installed: false },
});

/** {@link toolsLayer} over fixed places, with settings in memory and no tools folder of use. */
const layerAt = (locations: ToolLocations, specs?: ReadonlyArray<ToolSpec>) =>
  toolsLayer({
    toolsDir: join(root, "no-tools-dir"),
    locate: (spec) => locations[spec.id],
    ...(specs === undefined ? {} : { specs }),
  }).pipe(Layer.provide(memorySettings().layer));

describe("toolsLayer", () => {
  test("runs each version command once, as it is built, and answers from that", async () => {
    const calls = join(root, "calls");
    const counted = (name: string, line: string) =>
      script(name, `echo ${name} >> "${calls}"; echo "${line}"`);
    mkdirSync(join(root, "counted-ffmpeg"));
    script("counted-ffmpeg/ffprobe", "echo 'ffprobe version N-1-gabc Copyright'");
    const locations = everyAt(
      {
        aria2: counted("counted-aria2", "aria2 version 1.37.0"),
        ytdlp: counted("counted-ytdlp", "2026.12.22.232701"),
        ffmpeg: counted("counted-ffmpeg/ffmpeg", "ffmpeg version N-1-gabc Copyright"),
        quickjs: counted("counted-qjs", "0.19.0"),
      },
      "env",
    );
    const listed = await Effect.runPromise(
      Effect.gen(function* () {
        const tools = yield* Tools;
        return [yield* tools.list, yield* tools.list];
      }).pipe(Effect.provide(layerAt(locations))),
    );
    expect(listed[0]?.map((tool) => [tool.id, tool.name, tool.version, tool.status])).toEqual([
      ["aria2", "aria2", "1.37.0", "ok"],
      ["ytdlp", "yt-dlp", "2026.12.22.232701", "ok"],
      ["ffmpeg", "ffmpeg", "N-1-gabc", "ok"],
      ["quickjs", "QuickJS-NG", "0.19.0", "ok"],
      // Not installed, so not run.
      ["deno", "Deno", null, "missing"],
    ]);
    expect(listed[0]?.[0]).toEqual({
      id: "aria2",
      name: "aria2",
      role: "Direct downloads & torrents",
      version: "1.37.0",
      status: "ok",
      reason: null,
      source: "env",
      release: null,
      // Set by its variable: the operator's copy, which the Tools page does not update.
      updatable: false,
      onDemand: false,
      installed: true,
      updatedAt: null,
      unusedUpdate: null,
      latest: null,
    });
    expect(listed[1]).toEqual(listed[0]);
    expect(readFileSync(calls, "utf8").trim().split("\n").sort()).toEqual([
      "counted-aria2",
      "counted-ffmpeg/ffmpeg",
      "counted-qjs",
      "counted-ytdlp",
    ]);
  });

  test("lists missing programs with their reasons and releases, and logs them, without failing", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const gone = join(root, "gone");
    const release = { tag: "v0.19.0", publishedAt: "2026-12-23T22:59:14Z" };
    const locations: ToolLocations = {
      ...everyAt(
        {
          aria2: join(gone, "aria2c"),
          ytdlp: join(gone, "yt-dlp"),
          ffmpeg: join(gone, "ffmpeg"),
          quickjs: join(gone, "qjs"),
        },
        "image",
      ),
      quickjs: located(join(gone, "qjs"), "image", release),
    };
    const listed = await Effect.runPromise(
      Tools.use((tools) => tools.list).pipe(Effect.provide(layerAt(locations))),
    );
    // Deno is not installed: missing, but no warning, as nothing is wrong.
    expect(listed.map((tool) => tool.status)).toEqual([
      "missing",
      "missing",
      "missing",
      "missing",
      "missing",
    ]);
    expect(listed[4]?.reason).toBe("Not installed. Install it from this page to use it.");
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("Deno"));
    expect(listed[3]).toEqual({
      id: "quickjs",
      name: "QuickJS-NG",
      role: "EJS engine",
      version: null,
      status: "missing",
      reason: `Nothing found at ${join(gone, "qjs")}.`,
      source: "image",
      release,
      updatable: true,
      onDemand: false,
      installed: true,
      updatedAt: null,
      unusedUpdate: null,
      latest: null,
    });
    expect(warn).toHaveBeenCalledWith(
      `aria2 is missing: Nothing found at ${join(gone, "aria2c")}.`,
    );
    expect(warn).toHaveBeenCalledWith(
      `yt-dlp is missing: Nothing found at ${join(gone, "yt-dlp")}.`,
    );
    warn.mockRestore();
  });
});
