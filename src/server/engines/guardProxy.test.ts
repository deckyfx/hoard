import { expect, test } from "bun:test";
import { connect, createServer } from "node:net";

import { eventually } from "../jobs/testKit.testing.ts";
import { startGuardProxy } from "./guardProxy.ts";

test("does not dial once the download it served has ended", async () => {
  let dialled = 0;
  const target = createServer(() => (dialled += 1));
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  const address = target.address();
  const targetPort = typeof address === "object" && address ? address.port : 0;

  const asked = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();
  const proxy = await startGuardProxy({
    check: async () => {
      asked.resolve();
      await checked.promise;
      return { status: "allowed", addresses: ["127.0.0.1"] };
    },
  });
  const session = proxy.open(() => {});
  const client = connect(Number(new URL(session.url).port), "127.0.0.1");
  client.on("error", () => {});
  const auth = Buffer.from(`${session.user}:${session.password}`).toString("base64");
  client.write(
    `CONNECT files.example:${targetPort} HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
  );

  await asked.promise;
  session.close();
  checked.resolve();
  await Bun.sleep(100);

  expect(dialled).toBe(0);
  client.destroy();
  await proxy.close();
  target.close();
});

/**
 * An origin that records everything it was sent and answers `hello`, closing
 * the connection, or keeping it open as a keep-alive server does.
 */
const recordingOrigin = async (keepAlive = false) => {
  const heads: Array<string> = [];
  const received: Array<string> = [];
  const origin = createServer((socket) => {
    let text = "";
    let answered = false;
    socket.on("data", (chunk) => {
      text += chunk.toString("latin1");
      received.push(chunk.toString("latin1"));
      if (answered || !text.includes("\r\n\r\n")) return;
      answered = true;
      heads.push(text.slice(0, text.indexOf("\r\n\r\n")));
      const answer = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n";
      if (keepAlive)
        socket.write(`${answer}Connection: keep-alive\r\nKeep-Alive: timeout=5\r\n\r\nhello`);
      else socket.end(`${answer}Connection: close\r\n\r\nhello`);
    });
  });
  await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
  const address = origin.address();
  return {
    heads,
    received: () => received.join(""),
    origin,
    port: typeof address === "object" && address ? address.port : 0,
  };
};

/** Sends `head` through the proxy and reads everything it answers until it closes. */
const through = async (proxyUrl: string, head: string): Promise<string> => {
  const client = connect(Number(new URL(proxyUrl).port), "127.0.0.1");
  let answer = "";
  client.on("data", (chunk) => (answer += chunk.toString("latin1")));
  client.write(head);
  await new Promise<void>((resolve) => client.on("close", () => resolve()));
  return answer;
};

const basic = (user: string, password: string) =>
  `Proxy-Authorization: Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

test("forwards a plain-HTTP request to the checked address, rewritten for the origin", async () => {
  const { heads, origin, port } = await recordingOrigin();
  const checked: Array<string> = [];
  const proxy = await startGuardProxy({
    check: async (hostname) => {
      checked.push(hostname);
      return { status: "allowed", addresses: ["127.0.0.1"] };
    },
  });
  const session = proxy.open(() => {});

  const answer = await through(
    session.url,
    `GET http://media.example:${port}/clip.mp4?sig=1 HTTP/1.1\r\n` +
      `Host: elsewhere.example\r\n${basic(session.user, session.password)}\r\n` +
      "Proxy-Connection: keep-alive\r\nConnection: keep-alive\r\nRange: bytes=10-\r\n" +
      "User-Agent: test\r\n\r\n",
  );

  expect(checked).toEqual(["media.example"]);
  expect(answer).toEndWith("\r\n\r\nhello");
  expect(heads).toEqual([
    `GET /clip.mp4?sig=1 HTTP/1.1\r\nHost: media.example:${port}\r\nRange: bytes=10-\r\n` +
      "User-Agent: test\r\nConnection: close",
  ]);
  session.close();
  await proxy.close();
  origin.close();
});

test("refuses a plain-HTTP request to a refused host, and reports it", async () => {
  const { heads, origin, port } = await recordingOrigin();
  const proxy = await startGuardProxy({
    check: async () => ({ status: "refused", reason: "The address is private" }),
  });
  let told = 0;
  const session = proxy.open(() => (told += 1));

  const answer = await through(
    session.url,
    `GET http://127.0.0.1:${port}/ HTTP/1.1\r\n${basic(session.user, session.password)}\r\n\r\n`,
  );

  expect(answer).toStartWith("HTTP/1.1 403 Forbidden");
  expect(session.refusal()).toBe("The address is private");
  expect(told).toBe(1);
  expect(heads).toEqual([]);
  session.close();
  await proxy.close();
  origin.close();
});

test("answers 400 to requests it does not forward, and 407 without the session's password", async () => {
  const proxy = await startGuardProxy({
    check: async () => ({ status: "allowed", addresses: ["127.0.0.1"] }),
  });
  const session = proxy.open(() => {});
  const auth = basic(session.user, session.password);
  for (const line of [
    // https in absolute form would leave the proxy to speak TLS; only CONNECT is used for it.
    "GET https://media.example/ HTTP/1.1",
    "GET http://user:secret@media.example/ HTTP/1.1",
    "GET /relative HTTP/1.1",
    "get http://media.example/ HTTP/1.1",
    "CONNECT media.example:0 HTTP/1.1",
  ]) {
    expect([
      line,
      (await through(session.url, `${line}\r\n${auth}\r\n\r\n`)).split("\r\n")[0],
    ]).toEqual([line, "HTTP/1.1 400 Bad Request"]);
  }
  const unauthorised = await through(session.url, "GET http://media.example/ HTTP/1.1\r\n\r\n");
  expect(unauthorised).toStartWith("HTTP/1.1 407");
  session.close();
  await proxy.close();
});

test("forwards one request per connection: the client is told to close, a second request is never sent", async () => {
  const { heads, received, origin, port } = await recordingOrigin(true);
  const proxy = await startGuardProxy({
    check: async () => ({ status: "allowed", addresses: ["127.0.0.1"] }),
  });
  const session = proxy.open(() => {});
  const auth = basic(session.user, session.password);

  // A second request on the same connection, for another host, right after the first.
  const client = connect(Number(new URL(session.url).port), "127.0.0.1");
  let answer = "";
  client.on("data", (chunk) => (answer += chunk.toString("latin1")));
  client.write(
    `GET http://a.example:${port}/one HTTP/1.1\r\n${auth}\r\n\r\n` +
      `GET http://b.example:${port}/two HTTP/1.1\r\n${auth}\r\nCookie: b=secret\r\n\r\n`,
  );
  await eventually(() => answer.endsWith("hello"));
  // And once more after the answer, as a client that ignored "Connection: close" would.
  client.write(`GET http://b.example:${port}/three HTTP/1.1\r\n${auth}\r\n\r\n`);
  await Bun.sleep(100);
  client.destroy();

  expect(answer).toBe("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
  expect(heads).toHaveLength(1);
  expect(received()).not.toContain("/two");
  expect(received()).not.toContain("/three");
  expect(received()).not.toContain("secret");
  session.close();
  await proxy.close();
  origin.close();
});

test("forwards a request's body of a stated length, and refuses a chunked one", async () => {
  const { received, origin, port } = await recordingOrigin();
  const proxy = await startGuardProxy({
    check: async () => ({ status: "allowed", addresses: ["127.0.0.1"] }),
  });
  const session = proxy.open(() => {});
  const auth = basic(session.user, session.password);

  const posted = await through(
    session.url,
    `POST http://a.example:${port}/api HTTP/1.1\r\n${auth}\r\nContent-Length: 11\r\n\r\n{"a":"yes"}`,
  );
  expect(posted).toEndWith("hello");
  expect(received()).toEndWith('\r\n\r\n{"a":"yes"}');

  for (const header of [
    "Transfer-Encoding: chunked",
    "Content-Length: 1\r\nContent-Length: 2",
    "Content-Length: -1",
  ]) {
    const refused = await through(
      session.url,
      `POST http://a.example:${port}/api HTTP/1.1\r\n${auth}\r\n${header}\r\n\r\n`,
    );
    expect([header, refused.split("\r\n")[0]]).toEqual([header, "HTTP/1.1 400 Bad Request"]);
  }
  session.close();
  await proxy.close();
  origin.close();
});
