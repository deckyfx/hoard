import { createServer, type IncomingHttpHeaders, type RequestListener } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** A program for the tests that run the real tools: `.tools/` in this folder or one above, else the `PATH`'s. */
export const findTool = (inTools: string, onPath: string): string | null => {
  for (let folder = import.meta.dir; folder !== dirname(folder); folder = dirname(folder)) {
    const path = join(folder, ".tools", inTools);
    if (existsSync(path)) return path;
  }
  return Bun.which(onPath);
};

const ffmpegPath = findTool("ffmpeg/bin/ffmpeg", "ffmpeg");

/** yt-dlp and the programs it runs; tests of the real ones skip unless `REAL`. */
export const MEDIA_TOOLS = {
  YTDLP: findTool("yt-dlp/yt-dlp", "yt-dlp"),
  FFMPEG: ffmpegPath,
  QJS: findTool("quickjs/qjs", "qjs"),
  FFPROBE: ffmpegPath === null ? null : join(dirname(ffmpegPath), "ffprobe"),
  REAL: findTool("yt-dlp/yt-dlp", "yt-dlp") !== null && ffmpegPath !== null,
} as const;

/** One request the fixture received. */
export interface SeenRequest {
  readonly host: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
}

/** Repeatable pseudo-random content, so a wrong or shifted range is noticed. */
export const content = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  let state = 0x2545f491;
  for (let i = 0; i < size; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state & 0xff;
  }
  return bytes;
};

/**
 * A throwaway HTTP server on a loopback port.
 *
 * `/file/<name>` serves `size` bytes. Query: `rate` bytes per second, `cd` a
 * Content-Disposition file name, `norange=1`, `login=name=value` for a cookie
 * that must be present. `/redirect?to=` redirects; `/status/<code>` fails.
 */
export const startFixture = async (tls?: { readonly key: Buffer; readonly cert: Buffer }) => {
  const seen: SeenRequest[] = [];
  const handle: RequestListener = (req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    seen.push({ host: req.headers.host ?? "", path: url.pathname, headers: req.headers });
    const query = url.searchParams;

    if (url.pathname === "/redirect") {
      res.writeHead(302, { location: query.get("to") ?? "/" }).end();
      return;
    }
    if (url.pathname.startsWith("/status/")) {
      res.writeHead(Number(url.pathname.slice(8))).end();
      return;
    }
    const login = query.get("login");
    if (login && !(req.headers.cookie ?? "").split(/;\s*/).includes(login)) {
      res.writeHead(401).end();
      return;
    }

    const data = content(Number(query.get("size") ?? 1000));
    const range = query.get("norange") ? null : /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const from = range ? Number(range[1]) : 0;
    const to = range?.[2] ? Number(range[2]) + 1 : data.length;
    const disposition = query.get("cd");
    res.writeHead(range ? 206 : 200, {
      "content-length": to - from,
      ...(range ? { "content-range": `bytes ${from}-${to - 1}/${data.length}` } : {}),
      ...(query.get("norange") ? {} : { "accept-ranges": "bytes" }),
      ...(disposition ? { "content-disposition": `attachment; filename="${disposition}"` } : {}),
    });

    const rate = Number(query.get("rate") ?? 0);
    if (!rate) {
      res.end(data.subarray(from, to));
      return;
    }
    const step = Math.ceil(rate / 20);
    let offset = from;
    const timer = setInterval(() => {
      res.write(data.subarray(offset, Math.min(offset + step, to)));
      offset += step;
      if (offset >= to) {
        clearInterval(timer);
        res.end();
      }
    }, 50);
    res.on("close", () => clearInterval(timer));
  };
  const server = tls ? createTlsServer(tls, handle) : createServer(handle);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No fixture port");

  return {
    port: address.port,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/** A port that only counts who connects, to prove that nobody did. */
export const startTrap = async () => {
  let connections = 0;
  const server = createTcpServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No trap port");
  return {
    port: address.port,
    connections: () => connections,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};
