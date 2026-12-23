import { describe, expect, test } from "bun:test";
import { Effect, Redacted } from "effect";

import { SAVED, testBrowser, type Setup } from "../testing.ts";
import { checkConnection, Connection, connectionPill, serverVersion } from "./connection.ts";

/** Asks the in-memory server with `settings`, as the popup does with the saved ones. */
const check = (setup: Setup, settings = setup.settings ?? SAVED) =>
  Effect.runPromise(checkConnection(settings).pipe(Effect.provide(testBrowser(setup).layer)));

describe("connection", () => {
  test("is connected, with the server's version, when the key is accepted", async () => {
    const connection = await check({});
    expect(connection).toEqual(Connection.Connected({ server: SAVED.server, version: "0.1.0" }));
    expect(connectionPill(connection)).toEqual({ text: "Connected · v0.1.0", tone: "success" });
  });

  test("sends the key only where it is needed, not to the public health check", async () => {
    const browser = testBrowser({});
    await Effect.runPromise(checkConnection(SAVED).pipe(Effect.provide(browser.layer)));
    expect(browser.state.requests).toEqual([
      { path: "/api/health", authorization: null },
      { path: "/api/me", authorization: `Bearer ${Redacted.value(SAVED.apiKey)}` },
    ]);
  });

  test("tells a wrong key from a server that can't be reached", async () => {
    const wrong = await check({ settings: { ...SAVED, apiKey: Redacted.make("hk_wrong") } });
    expect(wrong._tag).toBe("WrongKey");
    expect(connectionPill(wrong).text).toBe("Wrong key");
    // The server answered its health check, so its version is known.
    expect(serverVersion(wrong)).toBe("0.1.0");

    const away = await check({ unreachable: true });
    expect(away._tag).toBe("Unreachable");
    expect(connectionPill(away).text).toBe("Can't reach the server");
    expect(serverVersion(away)).toBeNull();
  });

  test("has nothing to ask without a server", () => {
    const none = Connection.NoServer();
    expect(none).toEqual(Connection.NoServer());
    expect(connectionPill(none).text).toBe("No server set");
  });
});
