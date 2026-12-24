import { connect, createServer, type Socket } from "node:net";

import type { HostGuard } from "../jobs/hostGuard.ts";

/** Longest request head accepted from a downloader. */
const MAX_HEAD_BYTES = 8192;

/** Longest head of an origin's answer to a forwarded plain-HTTP request. */
const MAX_ANSWER_HEAD_BYTES = 64 * 1024;

/** Time allowed to open one connection. */
const CONNECT_TIMEOUT_MS = 15_000;

/** One download's access to the proxy. */
export interface ProxySession {
  /** Value of `--all-proxy`; holds no secret. */
  readonly url: string;
  readonly user: string;
  readonly password: string;
  /** Why a host was refused, once one was. */
  readonly refusal: () => string | null;
  /** The last host that could not be resolved or reached. */
  readonly unreachable: () => string | null;
  /** Ends the session and drops its connections. */
  readonly close: () => void;
}

/** A loopback proxy that only tunnels to hosts the guard allows. */
export interface GuardProxy {
  /** @param onRefused - Called when this session asks for a refused host. */
  open(onRefused: () => void): ProxySession;
  close(): Promise<void>;
}

interface Session {
  readonly sockets: Set<Socket>;
  refusal: string | null;
  unreachable: string | null;
  readonly onRefused: () => void;
}

/**
 * Connects to one address, or resolves to `null`. The socket joins `sockets` at
 * once, so destroying those also ends an attempt still in progress.
 */
const dial = (host: string, port: number, sockets: Set<Socket>): Promise<Socket | null> =>
  new Promise((resolve) => {
    const socket = connect({ host, port });
    sockets.add(socket);
    const fail = () => {
      sockets.delete(socket);
      socket.destroy();
      resolve(null);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, fail);
    socket.once("error", fail);
    // Destroying a socket closes it without an error.
    socket.once("close", fail);
    socket.once("connect", () => {
      socket.setTimeout(0);
      socket.off("error", fail);
      socket.off("close", fail);
      resolve(socket);
    });
  });

const reply = (client: Socket, status: string): void => {
  client.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
};

/** Headers that belong to the hop to the proxy, or that the forwarded request sets itself. */
const HOP_HEADERS = /^(proxy-authorization|proxy-connection|connection|keep-alive|host)\s*:/i;

/** Headers of an origin's answer that would keep the client's connection open for another request. */
const ANSWER_HOP_HEADERS = /^(connection|keep-alive|proxy-connection)\s*:/i;

/** Where a request asks to go, and for a plain-HTTP one, the head to send there. */
interface Target {
  readonly hostname: string;
  readonly port: number;
  /** `null` for a `CONNECT` tunnel, whose bytes pass untouched. */
  readonly head: string | null;
  /** The plain-HTTP request's body length, from its `Content-Length`; 0 without one. */
  readonly bodyBytes: number;
}

/**
 * Reads where a request goes: `CONNECT host:port` (aria2, and yt-dlp for
 * https), or a plain-HTTP request in absolute form, `GET http://host/path`
 * (yt-dlp for http). The latter is rewritten for the origin server: its path
 * only, its own `Host`, no proxy credentials, and `Connection: close` so the
 * connection serves this one request and the next one is checked anew.
 */
const readTarget = (requestLine: string, headers: ReadonlyArray<string>): Target | null => {
  const tunnel = /^CONNECT (\S+):(\d{1,5}) HTTP\/1\.[01]$/.exec(requestLine);
  if (tunnel) {
    const [, authority = "", port = ""] = tunnel;
    const hostname = URL.parse(`http://${authority}`)?.hostname;
    return hostname ? { hostname, port: Number(port), head: null, bodyBytes: 0 } : null;
  }
  const plain = /^([A-Z]+) (http:\/\/\S+) HTTP\/1\.[01]$/.exec(requestLine);
  const [, method = "", address = ""] = plain ?? [];
  const url = URL.parse(address);
  if (!plain || !url || url.protocol !== "http:" || url.username || url.password) return null;
  // Only a body of a stated length can be told apart from a second request after it.
  if (headers.some((header) => /^transfer-encoding\s*:/i.test(header))) return null;
  const lengths = headers.flatMap((header) => {
    const value = /^content-length\s*:\s*(.*)$/i.exec(header)?.[1];
    return value === undefined ? [] : [value.trim()];
  });
  if (lengths.length > 1 || (lengths[0] !== undefined && !/^\d{1,12}$/.test(lengths[0]))) {
    return null;
  }
  const head = [
    `${method} ${url.pathname}${url.search} HTTP/1.1`,
    `Host: ${url.host}`,
    ...headers.filter((header) => header !== "" && !HOP_HEADERS.test(header)),
    "Connection: close",
    "",
    "",
  ].join("\r\n");
  return {
    hostname: url.hostname,
    port: Number(url.port || 80),
    head,
    bodyBytes: Number(lengths[0] ?? 0),
  };
};

/**
 * Sends one plain-HTTP request to its checked origin and its answer back, and
 * nothing more: every request must pass the host check, so a client cannot
 * reuse the connection for another one. The answer's head tells the client
 * the connection closes after it, whatever the origin says, and any byte past
 * the request's body is dropped unsent.
 */
const forwardOne = (
  client: Socket,
  server: Socket,
  head: string,
  rest: Buffer,
  bodyBytes: number,
): void => {
  let bodyLeft = bodyBytes;
  // Bytes past the body are a next request: dropped unsent, never forwarded.
  const sendBody = (chunk: Buffer) => {
    const body = chunk.subarray(0, bodyLeft);
    bodyLeft -= body.length;
    if (body.length > 0) server.write(body);
  };
  server.write(head, "latin1");
  sendBody(rest);
  client.on("data", sendBody);
  client.resume();

  let answer = Buffer.alloc(0);
  let headSent = false;
  server.on("data", (chunk: Buffer) => {
    if (headSent) {
      // Backpressure: the origin waits while the client is slow to read.
      if (!client.write(chunk)) {
        server.pause();
        client.once("drain", () => server.resume());
      }
      return;
    }
    answer = Buffer.concat([answer, chunk]);
    const end = answer.indexOf("\r\n\r\n");
    if (end < 0) {
      if (answer.length > MAX_ANSWER_HEAD_BYTES) client.destroy();
      return;
    }
    headSent = true;
    const lines = answer
      .toString("latin1", 0, end)
      .split("\r\n")
      .filter((line, index) => index === 0 || !ANSWER_HOP_HEADERS.test(line));
    client.write([...lines, "Connection: close", "", ""].join("\r\n"), "latin1");
    const body = answer.subarray(end + 4);
    if (body.length > 0) client.write(body);
  });
  server.on("end", () => client.end());
};

/**
 * Starts the proxy on an ephemeral loopback port. Every request, redirects
 * included, comes here: aria2's through `CONNECT`, yt-dlp's through `CONNECT`
 * for https and as plain-HTTP requests for http. So each host is checked here
 * and the connection goes to the address that was checked (no DNS rebinding).
 * The proxy copies bytes and never stores what passes through; of a plain-HTTP
 * request it reads only the head, to send it on.
 */
export const startGuardProxy = async (guard: HostGuard["Service"]): Promise<GuardProxy> => {
  const sessions = new Map<string, Session>();
  const clients = new Set<Socket>();

  const tunnel = async (client: Socket, head: string, rest: Buffer): Promise<void> => {
    const [requestLine = "", ...headers] = head.split("\r\n");
    const credentials = headers
      .map((header) => /^proxy-authorization:\s*basic\s+(\S+)/i.exec(header)?.[1])
      .find((value) => value !== undefined);
    const password =
      Buffer.from(credentials ?? "", "base64")
        .toString()
        .split(":")[1] ?? "";
    const session = sessions.get(password);
    if (!session) return reply(client, "407 Proxy Authentication Required");

    const target = readTarget(requestLine, headers);
    if (target === null || target.port < 1 || target.port > 65_535) {
      return reply(client, "400 Bad Request");
    }
    const { hostname, port } = target;

    const verdict = await guard.check(hostname);
    if (verdict.status !== "allowed") {
      if (verdict.status === "unresolved") {
        session.unreachable = verdict.reason;
        // 503 lets aria2 try again: the name may resolve later.
        return reply(client, "503 Service Unavailable");
      }
      session.refusal = verdict.reason;
      reply(client, "403 Forbidden");
      return session.onRefused();
    }

    // The download may end while a host is being checked or dialled.
    const over = () => client.destroyed || !sessions.has(password);
    let upstream: Socket | null = null;
    for (const address of verdict.addresses) {
      if (over()) break;
      upstream = await dial(address, port, session.sockets);
      if (upstream) break;
    }
    if (over()) {
      upstream?.destroy();
      client.destroy();
      return;
    }
    if (!upstream) {
      session.unreachable = `Could not connect to ${hostname}`;
      return reply(client, "503 Service Unavailable");
    }

    const server = upstream;
    session.sockets.add(client);
    server.on("error", () => client.destroy());
    client.on("close", () => {
      server.destroy();
      session.sockets.delete(client);
      session.sockets.delete(server);
    });
    if (target.head !== null) {
      forwardOne(client, server, target.head, rest, target.bodyBytes);
      return;
    }
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (rest.length > 0) server.write(rest);
    // `pipe` applies backpressure in both directions.
    client.pipe(server);
    server.pipe(client);
  };

  const server = createServer((client) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
    client.on("error", () => client.destroy());

    let buffered = Buffer.alloc(0);
    const readHead = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buffered.length > MAX_HEAD_BYTES) client.destroy();
        return;
      }
      client.off("data", readHead);
      client.pause();
      void tunnel(client, buffered.toString("latin1", 0, end), buffered.subarray(end + 4)).catch(
        () => client.destroy(),
      );
    };
    client.on("data", readHead);
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("No proxy port"));
      else resolve(address.port);
    });
  });

  return {
    open: (onRefused) => {
      const password = crypto.randomUUID();
      const session: Session = {
        sockets: new Set(),
        refusal: null,
        unreachable: null,
        onRefused,
      };
      sessions.set(password, session);
      return {
        url: `http://127.0.0.1:${port}`,
        user: "hoard",
        password,
        refusal: () => session.refusal,
        unreachable: () => session.unreachable,
        close: () => {
          sessions.delete(password);
          for (const socket of session.sockets) socket.destroy();
        },
      };
    },
    close: () =>
      new Promise((resolve) => {
        // Sockets still being dialled are only known to their session.
        for (const session of sessions.values()) {
          for (const socket of session.sockets) socket.destroy();
        }
        sessions.clear();
        for (const client of clients) client.destroy();
        server.close(() => resolve());
      }),
  };
};
