import { connect, createServer, type Socket } from "node:net";

import type { HostGuard } from "../jobs/hostGuard.ts";

/** Longest request head accepted from aria2. */
const MAX_HEAD_BYTES = 8192;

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

/**
 * Starts the proxy on an ephemeral loopback port. aria2 sends every request,
 * redirects included, through `CONNECT`, so each host is checked here and the
 * connection goes to the address that was checked (no DNS rebinding). The proxy
 * copies bytes and never reads or stores what passes through.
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

    const target = /^CONNECT (\S+):(\d{1,5}) HTTP\/1\.[01]$/.exec(requestLine);
    const [, authority, port] = target ?? [];
    const hostname = authority && URL.parse(`http://${authority}`)?.hostname;
    if (!hostname || !port) return reply(client, "400 Bad Request");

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
      upstream = await dial(address, Number(port), session.sockets);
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
