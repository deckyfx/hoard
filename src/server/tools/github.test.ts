import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GITHUB, GitHub, MAX_ASSET_BYTES, sumFor, UpdateProblem } from "./github.ts";
import { DENO, FFMPEG, QUICKJS, YTDLP } from "./specs.ts";
import { type FakeGitHub, sha256, startFakeGitHub } from "./tools.testing.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-github-"));
let fake: FakeGitHub;
let github: GitHub;
beforeAll(async () => {
  fake = await startFakeGitHub();
  github = new GitHub(fake.options);
});
afterAll(async () => {
  await fake.close();
  rmSync(root, { recursive: true, force: true });
});

/** A release as the API lists it, its files served by the fake. */
const release = (
  tag: string,
  publishedAt: string | null,
  assets: ReadonlyArray<{ name: string; body?: string; size?: number; digest?: string | null }>,
) => {
  for (const asset of assets) fake.files.set(`/files/${asset.name}`, { body: asset.body ?? "" });
  return {
    tag_name: tag,
    published_at: publishedAt,
    draft: false,
    assets: assets.map((asset) => ({
      name: asset.name,
      size: asset.size ?? (asset.body ?? "").length,
      browser_download_url: fake.url(tag, asset.name),
      digest: asset.digest === undefined ? `sha256:${sha256(asset.body ?? "")}` : asset.digest,
    })),
  };
};

/** The problem `promise` fails with. */
const problem = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof UpdateProblem) return error.message;
    throw error;
  }
  throw new Error("It did not fail");
};

describe("GitHub's own addresses", () => {
  test("downloads come from github.com over HTTPS, redirects only to *.githubusercontent.com", () => {
    const at = (url: string) => new URL(url);
    expect(GITHUB.isDownload(at("https://github.com/denoland/deno/releases/download/v1/x"))).toBe(
      true,
    );
    expect(GITHUB.isDownload(at("http://github.com/x"))).toBe(false);
    expect(GITHUB.isDownload(at("https://github.com:8443/x"))).toBe(false);
    expect(GITHUB.isDownload(at("https://api.github.com/x"))).toBe(false);
    expect(GITHUB.isDownload(at("https://github.com.example.org/x"))).toBe(false);
    expect(GITHUB.isRedirect(at("https://release-assets.githubusercontent.com/x"))).toBe(true);
    expect(GITHUB.isRedirect(at("https://objects.githubusercontent.com/x"))).toBe(true);
    expect(GITHUB.isRedirect(at("http://objects.githubusercontent.com/x"))).toBe(false);
    expect(GITHUB.isRedirect(at("https://githubusercontent.com.example.org/x"))).toBe(false);
    expect(GITHUB.isRedirect(at("https://githubusercontent.com/x"))).toBe(false);
    expect(GITHUB.isRedirect(at("https://github.com/x"))).toBe(false);
  });
});

describe("the newest release", () => {
  test("of yt-dlp: the latest release, the asset for this machine, its sum from SHA2-256SUMS", async () => {
    fake.api.set(
      "/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest",
      release("2026.12.24.000101", "2026-12-24T00:05:00Z", [
        { name: "yt-dlp" },
        { name: "yt-dlp_linux", body: "x64" },
        { name: "yt-dlp_linux_aarch64", body: "arm" },
        { name: "yt-dlp_linux.zip" },
        { name: "SHA2-256SUMS", body: "sums" },
      ]),
    );
    const found = await github.newest(YTDLP.updater!, "arm64");
    expect(found).toEqual({
      tag: "2026.12.24.000101",
      publishedAt: "2026-12-24T00:05:00Z",
      version: "2026.12.24.000101",
      asset: {
        name: "yt-dlp_linux_aarch64",
        url: fake.url("2026.12.24.000101", "yt-dlp_linux_aarch64"),
        size: 3,
      },
      checksum: {
        kind: "file",
        file: { name: "SHA2-256SUMS", url: fake.url("2026.12.24.000101", "SHA2-256SUMS") },
      },
    });
  });

  test("of ffmpeg: the newest dated autobuild, never the moving latest, with its build", async () => {
    const assets = (build: string) => [
      { name: `ffmpeg-${build}-linux64-gpl-shared.tar.xz`, body: build },
      { name: `ffmpeg-n8.1.4-43-gfc652537fd-linux64-gpl-shared-8.1.tar.xz` },
      { name: "checksums.sha256" },
    ];
    fake.api.set("/repos/BtbN/FFmpeg-Builds/releases?per_page=30", [
      release("latest", "2026-12-24T14:02:46Z", assets("master-latest")),
      release("autobuild-2026-12-23-12-40", "2026-12-23T12:41:08Z", assets("N-130592-g2f9b44c128")),
      release("autobuild-2026-12-24-12-40", "2026-12-24T12:41:00Z", assets("N-130600-gabcdef0123")),
      release("autobuild-2026-12-22-12-44", "2026-12-22T12:46:08Z", assets("N-130566-g43ba638651")),
    ]);
    const found = await github.newest(FFMPEG.updater!, "x64");
    expect(found.tag).toBe("autobuild-2026-12-24-12-40");
    expect(found.version).toBe("N-130600-gabcdef0123");
    expect(found.asset.name).toBe("ffmpeg-N-130600-gabcdef0123-linux64-gpl-shared.tar.xz");
    expect(found.checksum).toMatchObject({ kind: "file", file: { name: "checksums.sha256" } });
  });

  test("of a renamed repository: an API redirect on the API's own origin is followed", async () => {
    fake.api.delete("/repos/BtbN/FFmpeg-Builds/releases?per_page=30");
    fake.redirects.set(
      "/repos/BtbN/FFmpeg-Builds/releases",
      `http://127.0.0.1:${fake.port}/repositories/1/releases?per_page=30`,
    );
    fake.api.set("/repositories/1/releases?per_page=30", [
      release("autobuild-2026-12-24-12-40", "2026-12-24T12:41:00Z", [
        { name: "ffmpeg-N-1-gabc-linux64-gpl-shared.tar.xz" },
        { name: "checksums.sha256" },
      ]),
    ]);
    expect((await github.newest(FFMPEG.updater!, "x64")).version).toBe("N-1-gabc");
    // To any other origin it is refused.
    fake.redirects.set("/repos/BtbN/FFmpeg-Builds/releases", "http://localhost:1/elsewhere");
    expect(await problem(github.newest(FFMPEG.updater!, "x64"))).toBe(
      "GitHub's API redirected somewhere Hoard does not go.",
    );
    fake.redirects.delete("/repos/BtbN/FFmpeg-Builds/releases");
  });

  test("of QuickJS-NG and Deno: the digest, or the asset's own .sha256sum", async () => {
    fake.api.set(
      "/repos/quickjs-ng/quickjs/releases/latest",
      release("v0.20.0", "2026-12-24T09:00:00Z", [
        { name: "qjs-linux-x86_64", body: "qjs" },
        { name: "qjs-linux-aarch64", body: "qjs-arm" },
      ]),
    );
    expect(await github.newest(QUICKJS.updater!, "x64")).toMatchObject({
      version: "0.20.0",
      checksum: { kind: "digest", sha256: sha256("qjs") },
    });
    fake.api.set(
      "/repos/denoland/deno/releases/latest",
      release("v2.9.10", "2026-12-22T15:00:04Z", [
        { name: "deno-x86_64-unknown-linux-gnu.zip", body: "zip" },
        { name: "deno-x86_64-unknown-linux-gnu.zip.sha256sum", body: "sum" },
        { name: "denort-x86_64-unknown-linux-gnu.zip" },
      ]),
    );
    expect(await github.newest(DENO.updater!, "x64")).toMatchObject({
      version: "2.9.10",
      asset: { name: "deno-x86_64-unknown-linux-gnu.zip" },
      checksum: { kind: "file", file: { name: "deno-x86_64-unknown-linux-gnu.zip.sha256sum" } },
    });
  });

  test("is refused with a tag, an asset, a size or an address that is not as expected", async () => {
    const path = "/repos/quickjs-ng/quickjs/releases/latest";
    const set = (value: object) => fake.api.set(path, value);
    const ask = () => problem(github.newest(QUICKJS.updater!, "x64"));

    set(release("nightly", "2026-12-24T09:00:00Z", [{ name: "qjs-linux-x86_64" }]));
    expect(await ask()).toBe("The newest release of quickjs-ng/quickjs has an unexpected tag.");
    set(release("v0.20.0", null, [{ name: "qjs-linux-x86_64" }]));
    expect(await ask()).toBe("The newest release of quickjs-ng/quickjs has no publish time.");
    set(release("v0.20.0", "2026-12-24T09:00:00Z", [{ name: "qjs-linux-aarch64" }]));
    expect(await ask()).toBe(
      "The newest release of quickjs-ng/quickjs has no build for this machine.",
    );
    set(
      release("v0.20.0", "2026-12-24T09:00:00Z", [
        { name: "qjs-linux-x86_64", size: MAX_ASSET_BYTES + 1 },
      ]),
    );
    expect(await ask()).toBe("qjs-linux-x86_64 is larger than Hoard accepts.");
    set(release("v0.20.0", "2026-12-24T09:00:00Z", [{ name: "qjs-linux-x86_64", digest: null }]));
    expect(await ask()).toBe("GitHub gave no SHA-256 for qjs-linux-x86_64.");
    // An asset listed at another release's address.
    const listed = release("v0.20.0", "2026-12-24T09:00:00Z", [{ name: "qjs-linux-x86_64" }]);
    set({
      ...listed,
      assets: listed.assets.map((asset) => ({
        ...asset,
        browser_download_url: fake.url("v0.1.0", asset.name),
      })),
    });
    expect(await ask()).toBe("GitHub listed qjs-linux-x86_64 at an unexpected address.");
    set({ not: "a release" });
    expect(await ask()).toBe("GitHub's answer was not a release.");
  });

  test("says when GitHub's hourly limit was reached, and when it cannot be reached", async () => {
    const limited = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response("{}", {
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798110000" },
        }),
    });
    try {
      const client = new GitHub({ ...fake.options, api: `http://127.0.0.1:${limited.port}` });
      expect(await problem(client.newest(QUICKJS.updater!, "x64"))).toBe(
        "GitHub's limit of 60 checks an hour for this address was reached. Try again after 2026-12-24T11:00:00.000Z.",
      );
    } finally {
      await limited.stop(true);
    }
    const closed = new GitHub({ ...fake.options, api: "http://127.0.0.1:1" });
    expect(await problem(closed.newest(QUICKJS.updater!, "x64"))).toStartWith(
      "Could not reach GitHub",
    );
  });
});

describe("a download", () => {
  test("follows redirects to the download hosts and hashes what it wrote", async () => {
    fake.files.set("/files/program", { body: "the program" });
    const path = join(root, "program");
    const sum = await github.download({ name: "program", url: fake.url("v1", "program") }, path);
    expect(sum).toBe(sha256("the program"));
    expect(readFileSync(path, "utf8")).toBe("the program");
    expect(fake.seen).toContain("/files/program");
  });

  test("refuses a file not on github.com, and a redirect to a host that is not GitHub's", async () => {
    const path = join(root, "refused");
    expect(
      await problem(
        github.download(
          { name: "elsewhere", url: `http://localhost:${fake.port}/files/program` },
          path,
        ),
      ),
    ).toBe("elsewhere is not offered from github.com over HTTPS.");
    // Redirected back to the download host itself, which is not a redirect host.
    fake.redirects.set(
      "/owner/repo/releases/download/v1/bounced",
      `${fake.options.api}/files/program`,
    );
    expect(
      await problem(github.download({ name: "bounced", url: fake.url("v1", "bounced") }, path)),
    ).toBe(
      `The download of bounced was redirected to 127.0.0.1:${fake.port}, which is not GitHub's.`,
    );
    fake.redirects.delete("/owner/repo/releases/download/v1/bounced");
  });

  test("refuses more than it may hold, by its length or as it arrives", async () => {
    const path = join(root, "big");
    fake.files.set("/files/declared", { body: "x".repeat(2000) });
    expect(
      await problem(
        github.download({ name: "declared", url: fake.url("v1", "declared") }, path, 1000),
      ),
    ).toBe("declared is larger than Hoard accepts.");
    fake.files.set("/files/streamed", { body: "x".repeat(2000), length: null });
    expect(
      await problem(
        github.download({ name: "streamed", url: fake.url("v1", "streamed") }, path, 1000),
      ),
    ).toBe("streamed is larger than Hoard accepts.");
    // A checksum file over 1 MiB.
    fake.files.set("/files/SUMS", { body: "x".repeat(1024 * 1024 + 1) });
    expect(await problem(github.text({ name: "SUMS", url: fake.url("v1", "SUMS") }))).toBe(
      "SUMS is larger than Hoard accepts.",
    );
  });

  test("of a missing file says what GitHub answered", async () => {
    expect(
      await problem(
        github.download({ name: "gone", url: fake.url("v1", "gone") }, join(root, "gone")),
      ),
    ).toBe("GitHub answered 404.");
  });
});

describe("a checksum file", () => {
  test("gives the sum on the line that names the asset", () => {
    const a = "a".repeat(64);
    const b = "B".repeat(64);
    const text = `${a}  yt-dlp\n${b}  yt-dlp_linux\n${"c".repeat(64)} *yt-dlp_linux.zip\n`;
    expect(sumFor(text, "yt-dlp_linux")).toBe("b".repeat(64));
    expect(sumFor(text, "yt-dlp_linux.zip")).toBe("c".repeat(64));
    expect(sumFor(text, "yt-dlp_linux_aarch64")).toBeNull();
    // A file of one bare hash, as some releases publish per asset.
    expect(sumFor(`${a}\n`, "deno.zip")).toBe(a);
    expect(sumFor(`${a}\n${a}\n`, "deno.zip")).toBeNull();
    expect(sumFor("not a sum  deno.zip", "deno.zip")).toBeNull();
  });
});
