/**
 * Helpers for the tools tests: locations, a fake GitHub on a loopback port,
 * and tar and zip archives built by hand, so a hostile entry can be made.
 */
import { createServer, type RequestListener } from "node:http";

import type { ToolRelease, ToolSource } from "../../domain/Tools.ts";
import type { GitHubOptions } from "./github.ts";
import type { ToolLocation } from "./version.ts";

/** A place of a program that is installed, with nothing about updates. */
export const located = (
  path: string,
  source: ToolSource,
  release: ToolRelease | null,
): ToolLocation => ({
  path,
  source,
  release,
  installed: true,
  installedAt: null,
  unusedUpdate: null,
});

/** One file the fake GitHub serves. */
export interface Served {
  readonly body: Uint8Array | string;
  /** `null` sends no `Content-Length` (chunked), so only the bytes as they come tell the size. */
  readonly length?: null;
}

/** A fake of GitHub: its API and its download hosts, on one loopback port. */
export interface FakeGitHub {
  readonly port: number;
  /** For the GitHub client: the API here, downloads from `127.0.0.1`, redirects to `localhost`. */
  readonly options: GitHubOptions;
  /** API answers by path, such as `/repos/quickjs-ng/quickjs/releases/latest`. */
  readonly api: Map<string, unknown>;
  /** Files by path, such as `/files/qjs`. */
  readonly files: Map<string, Served>;
  /** Paths redirected, to where: `/download/<name>` → `http://localhost:<port>/files/<name>`. */
  readonly redirects: Map<string, string>;
  /** Every path asked for, in order. */
  readonly seen: string[];
  /** The download address of a file, as a release lists it: redirected to `/files/<name>`. */
  url(tag: string, name: string): string;
  close(): Promise<void>;
}

/**
 * Starts a fake GitHub. A release's asset at `url(tag, name)` redirects to
 * `http://localhost:<port>/files/<name>` unless `redirects` says otherwise.
 */
export const startFakeGitHub = async (): Promise<FakeGitHub> => {
  const api = new Map<string, unknown>();
  const files = new Map<string, Served>();
  const redirects = new Map<string, string>();
  const seen: string[] = [];
  let port = 0;
  const handle: RequestListener = (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    seen.push(url.pathname + url.search);
    const answer = api.get(url.pathname + url.search) ?? api.get(url.pathname);
    if (answer !== undefined) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
      return;
    }
    const redirect = redirects.get(url.pathname);
    if (redirect !== undefined) {
      res.writeHead(302, { location: redirect }).end();
      return;
    }
    const download = /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/(.+)$/.exec(url.pathname);
    if (download !== null) {
      res.writeHead(302, { location: `http://localhost:${port}/files/${download[1]}` }).end();
      return;
    }
    const file = files.get(url.pathname);
    if (file === undefined) {
      res.writeHead(404).end();
      return;
    }
    const body = Buffer.from(file.body);
    res.writeHead(200, file.length === null ? {} : { "content-length": body.byteLength });
    res.end(body);
  };
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No fake GitHub port");
  port = address.port;
  const options: GitHubOptions = {
    api: `http://127.0.0.1:${port}`,
    isDownload: (url) => url.origin === `http://127.0.0.1:${port}`,
    isRedirect: (url) => url.origin === `http://localhost:${port}`,
    apiTimeoutMs: 5000,
    downloadTimeoutMs: 10_000,
  };
  return {
    port,
    options,
    api,
    files,
    redirects,
    seen,
    url: (tag, name) => `http://127.0.0.1:${port}/owner/repo/releases/download/${tag}/${name}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/** The SHA-256 of `data`, in hex. */
export const sha256 = (data: Uint8Array | string): string =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

/** One entry of a hand-made tar. */
export interface TarInput {
  readonly path: string;
  readonly type?: "file" | "directory" | "symlink" | "hardlink";
  readonly data?: string | Uint8Array;
  readonly linkTarget?: string;
  readonly mode?: number;
}

/** An octal number field of `length` bytes, NUL-ended. */
const octal = (value: number, length: number): string =>
  `${value.toString(8).padStart(length - 1, "0")}\0`;

/** A ustar archive of `entries`, exactly as given, with no checks. */
export const tarOf = (entries: ReadonlyArray<TarInput>): Uint8Array => {
  const blocks: Uint8Array[] = [];
  const encoder = new TextEncoder();
  for (const entry of entries) {
    const data =
      typeof entry.data === "string"
        ? encoder.encode(entry.data)
        : (entry.data ?? new Uint8Array(0));
    const type = entry.type ?? "file";
    const header = new Uint8Array(512);
    const put = (at: number, value: string) => header.set(encoder.encode(value), at);
    put(0, entry.path);
    put(100, octal(entry.mode ?? (type === "directory" ? 0o755 : 0o644), 8));
    put(108, octal(1001, 8));
    put(116, octal(1001, 8));
    put(124, octal(type === "file" ? data.byteLength : 0, 12));
    put(136, octal(0, 12));
    put(148, "        ");
    put(156, { file: "0", directory: "5", symlink: "2", hardlink: "1" }[type]);
    put(157, entry.linkTarget ?? "");
    put(257, "ustar\u000000");
    const sum = header.reduce((total, byte) => total + byte, 0);
    put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
    blocks.push(header);
    if (type === "file") {
      blocks.push(data);
      const pad = (512 - (data.byteLength % 512)) % 512;
      blocks.push(new Uint8Array(pad));
    }
  }
  blocks.push(new Uint8Array(1024));
  return Buffer.concat(blocks);
};

/** `bytes` compressed with the `xz` program. */
export const xz = (bytes: Uint8Array): Uint8Array => {
  const result = Bun.spawnSync(["xz", "-c", "-0"], { stdin: bytes });
  if (result.exitCode !== 0) throw new Error("xz failed");
  return result.stdout;
};

/** One entry of a hand-made zip, stored without compression. */
export interface ZipInput {
  readonly name: string;
  readonly data: string;
  /** The Unix mode, such as `0o100755` for a file or `0o120777` for a link. */
  readonly mode: number;
}

/** A zip of `entries`, with their names and modes exactly as given. */
export const zipOf = (entries: ReadonlyArray<ZipInput>): Uint8Array => {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = encoder.encode(entry.data);
    const crc = Bun.hash.crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.byteLength, true);
    local.setUint32(22, data.byteLength, true);
    local.setUint16(26, name.byteLength, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, (3 << 8) | 20, true);
    record.setUint16(6, 20, true);
    record.setUint32(16, crc, true);
    record.setUint32(20, data.byteLength, true);
    record.setUint32(24, data.byteLength, true);
    record.setUint16(28, name.byteLength, true);
    record.setUint32(38, (entry.mode << 16) >>> 0, true);
    record.setUint32(42, offset, true);
    central.push(new Uint8Array(record.buffer), name);
    offset += 30 + name.byteLength + data.byteLength;
  }
  const size = central.reduce((total, part) => total + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]);
};
