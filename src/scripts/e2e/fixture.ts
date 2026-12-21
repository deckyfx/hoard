import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** One request the fixture file route received. */
export interface SeenRequest {
  readonly path: string;
  /** Whether it carried the session cookie and a referer of the library page. */
  readonly authorised: boolean;
  /** The `Range` header as sent, for example `bytes=1000-`, or `null` for a full request. */
  readonly range: string | null;
}

/** Pause between two slices of the body, so there is time to pause and restart. */
const SLICE_DELAY_MS = 100;
/** Bytes written per slice: about 480 KB/s. */
const SLICE_BYTES = 48 * 1024;

/**
 * A site with a file behind a login.
 *
 * `/library` sets the session cookie and links to the file. `/files/report.bin`
 * answers 403 unless the request carries that cookie and a loopback referer,
 * and serves `data` slowly with `Range` support.
 *
 * It is `node:http` on purpose: `Bun.serve` drops `Content-Length` from a
 * slow stream, and without it the client cannot tell how far along it is.
 */
export class LoginSite {
  /** Value of the session cookie. Must never reach Hoard's log or database. */
  readonly cookieValue = `s3cr3t-${crypto.randomUUID()}`;
  /** Every request to `/files/`, in order. */
  readonly seen: SeenRequest[] = [];
  private readonly server: Server;

  constructor(
    /** What `/files/report.bin` serves. */
    readonly data: Uint8Array,
  ) {
    this.server = createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://fixture").pathname;
      if (path === "/library") {
        response.writeHead(200, {
          "content-type": "text/html",
          "set-cookie": `session=${this.cookieValue}; Path=/; HttpOnly`,
        });
        response.end('<!doctype html><title>Library</title><a href="/files/report.bin">report</a>');
        return;
      }
      void this.serveFile(request.headers, path, response);
    });
  }

  /** Listens on a free loopback port and returns the site's base address. */
  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Stops listening and drops open connections. */
  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Serves the file with the login check and optional range. */
  private async serveFile(
    headers: IncomingHttpHeaders,
    path: string,
    response: ServerResponse,
  ): Promise<void> {
    const authorised =
      (headers.cookie ?? "").includes(this.cookieValue) &&
      /^http:\/\/127\.0\.0\.1:\d+\/$/.test(headers.referer ?? "");
    const range = /bytes=(\d+)-(\d*)/.exec(headers.range ?? "");
    this.seen.push({ path, authorised, range: range?.[0] ?? null });
    if (!authorised) {
      response.writeHead(403);
      response.end("login required");
      return;
    }
    let at = range?.[1] ? Number(range[1]) : 0;
    const end = range?.[2] ? Number(range[2]) + 1 : this.data.length;
    response.writeHead(range ? 206 : 200, {
      "accept-ranges": "bytes",
      "content-length": String(end - at),
      "content-type": "application/octet-stream",
      ...(range ? { "content-range": `bytes ${at}-${end - 1}/${this.data.length}` } : {}),
    });
    while (at < end && !response.destroyed) {
      await Bun.sleep(SLICE_DELAY_MS);
      const next = Math.min(at + SLICE_BYTES, end);
      response.write(this.data.subarray(at, next));
      at = next;
    }
    response.end();
  }
}
