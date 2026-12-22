import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PASSWORD } from "../../domain/Auth.ts";
import { createApp } from "../app.ts";
import { LOGIN_LIMITS, LoginLimiter } from "../auth/limits.ts";
import { SETUP_KEY_FILE, SetupKey } from "../auth/setup-key.ts";
import { storageLayer } from "../db/index.ts";
import { Admins } from "../ports/Admins.ts";
import { type Call, call, TEST_ORIGIN, testRuntime } from "../testing.ts";
import { SESSION_COOKIE } from "./access.ts";

const cleanups: Array<() => void | Promise<void>> = [];
/** Everything the server printed during a test. */
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  for (const method of ["log", "warn", "error"] as const) {
    const spy = spyOn(console, method).mockImplementation(
      (...args) => void printed.push(args.join(" ")),
    );
    cleanups.push(() => spy.mockRestore());
  }
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ACCOUNT = { username: "owner", password: "correct horse battery" } as const;

/** A server with no admin, its setup key issued into a folder of its own. */
const fresh = (limits: { loginLimiter?: LoginLimiter; setupChecks?: LoginLimiter } = {}) => {
  const folder = mkdtempSync(join(tmpdir(), "hoard-setup-"));
  const runtime = testRuntime(storageLayer(join(folder, "hoard.db")));
  const setup = new SetupKey(folder);
  const key = setup.issue();
  const app = createApp(runtime, {
    setupKey: setup,
    ...(limits.loginLimiter ? { loginLimiter: limits.loginLimiter } : {}),
    ...(limits.setupChecks ? { setupChecks: limits.setupChecks } : {}),
  });
  cleanups.push(async () => {
    await runtime.dispose();
    rmSync(folder, { recursive: true, force: true });
  });
  /** `POST /api/setup`, from this server's own page unless told otherwise. */
  const post = (body: object, extra: Call = {}) =>
    call(app, "/api/setup", { method: "POST", origin: TEST_ORIGIN, body, ...extra });
  /** `POST /api/setup` with `json` as the body text, whatever JSON that is. */
  const postJson = (json: string) =>
    app.handle(
      new Request(`${TEST_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: json,
      }),
    );
  const admins = () => runtime.runPromise(Admins.use((all) => all.list));
  return { app, setup, key, folder, post, postJson, admins, runtime };
};

describe("POST /api/setup", () => {
  test("the right key makes the first admin and signs them in", async () => {
    const { app, post, key, setup, admins } = fresh();
    expect(await (await call(app, "/api/auth")).json()).toEqual({ adminConfigured: false });

    const response = await post({ setupKey: key, ...ACCOUNT });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ username: ACCOUNT.username });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^hoard_session=hs_[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");

    const token = new Bun.CookieMap(cookie).get(SESSION_COOKIE);
    const me = await call(app, "/api/me", { cookie: `${SESSION_COOKIE}=${token}` });
    expect(await me.json()).toEqual({ kind: "admin", username: ACCOUNT.username });
    expect(await (await call(app, "/api/auth")).json()).toEqual({ adminConfigured: true });
    expect((await admins()).map((admin) => admin.username)).toEqual([ACCOUNT.username]);
    // The password works for a normal sign-in too.
    const login = await call(app, "/api/login", {
      method: "POST",
      origin: TEST_ORIGIN,
      body: ACCOUNT,
    });
    expect(login.status).toBe(200);
    // The key is retired: memory and file.
    expect(setup.matches(key)).toBe(false);
  });

  test("a wrong key is refused with 403 and makes nothing", async () => {
    const { app, post, key, admins } = fresh();
    const wrong = await post({ setupKey: `${key}x`, ...ACCOUNT });
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get("set-cookie")).toBeNull();
    expect(JSON.stringify(await wrong.json())).not.toContain(key);
    expect(printed.join("\n")).not.toContain(key);
    expect(await admins()).toEqual([]);
    expect(await (await call(app, "/api/auth")).json()).toEqual({ adminConfigured: false });
    // The right key still works afterwards.
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });

  test("a missing or empty key, or no body at all, is refused with 403 before anything else", async () => {
    const { app, post, key, admins } = fresh();
    for (const body of [ACCOUNT, { setupKey: "", ...ACCOUNT }, { setupKey: "" }, {}]) {
      const response = await post(body);
      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    // No body, and a body that is not JSON.
    const bare = await call(app, "/api/setup", { method: "POST", origin: TEST_ORIGIN });
    expect(bare.status).toBe(403);
    expect(await admins()).toEqual([]);
    // Only a caller that has the key hears about a missing username or password.
    for (const body of [{ setupKey: key }, { setupKey: key, username: ACCOUNT.username }]) {
      expect((await post(body)).status).toBe(422);
    }
    expect((await post({ setupKey: key, username: "", password: "x" })).status).toBe(422);
    expect(await admins()).toEqual([]);
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });

  test("whatever the body looks like, the key is judged first: 403, no cookie, no hashing, no limiter", async () => {
    const limiter = new LoginLimiter();
    const checks = new LoginLimiter();
    const { postJson, post, key, admins, setup } = fresh({
      loginLimiter: limiter,
      setupChecks: checks,
    });
    const tooLong = "u".repeat(500);
    const hash = spyOn(Bun.password, "hash");
    const compared = spyOn(setup, "matches");
    try {
      const bodies: ReadonlyArray<unknown> = [
        { setupKey: "", username: null },
        { setupKey: 5 },
        { setupKey: null },
        { setupKey: [key], ...ACCOUNT },
        { setupKey: { key }, ...ACCOUNT },
        { setupKey: "k".repeat(100_000), ...ACCOUNT },
        { username: tooLong, password: ACCOUNT.password },
        { setupKey: `${key}x`, username: tooLong, password: ACCOUNT.password },
        { setupKey: "nope", username: 7, password: false },
        [key],
        "text",
        7,
        null,
      ];
      for (const body of bodies) {
        const response = await postJson(JSON.stringify(body));
        expect({ body, status: response.status }).toEqual({ body, status: 403 });
        expect(response.headers.get("set-cookie")).toBeNull();
      }
      expect(hash).not.toHaveBeenCalled();
      // Nothing longer than a key could be is ever compared, let alone hashed.
      expect(compared).toHaveBeenCalledTimes(bodies.length);
      for (const [given] of compared.mock.calls) expect(given.length).toBeLessThanOrEqual(200);
    } finally {
      hash.mockRestore();
      compared.mockRestore();
    }
    expect(limiter.waitSeconds("owner")).toBe(0);
    expect(checks.begin()).toBe(true);
    expect(await admins()).toEqual([]);
    // The right key still works afterwards.
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });

  test("only a caller with the key hears that a field is wrong: 422", async () => {
    const { post, key, admins } = fresh();
    const tooLong = "u".repeat(500);
    const bodies: ReadonlyArray<object> = [
      { setupKey: key, username: null, password: ACCOUNT.password },
      { setupKey: key, username: tooLong, password: ACCOUNT.password },
      { setupKey: key, username: ACCOUNT.username },
      { setupKey: key, username: ACCOUNT.username, password: 7 },
      { setupKey: key, username: ["owner"], password: ACCOUNT.password },
      { setupKey: key, username: ACCOUNT.username, password: "x".repeat(PASSWORD.maxBytes + 1) },
    ];
    for (const body of bodies) {
      const response = await post(body);
      expect({ body, status: response.status }).toEqual({ body, status: 422 });
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    expect(await admins()).toEqual([]);
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });

  test("with no key issued, nothing matches, not even an empty one", async () => {
    const folder = mkdtempSync(join(tmpdir(), "hoard-setup-"));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    const runtime = testRuntime(storageLayer(join(folder, "hoard.db")));
    cleanups.push(() => runtime.dispose());
    const app = createApp(runtime);
    const response = await call(app, "/api/setup", {
      method: "POST",
      origin: TEST_ORIGIN,
      body: { setupKey: "x", ...ACCOUNT },
    });
    expect(response.status).toBe(403);
  });

  test("a second setup is refused with 409 before any password is hashed", async () => {
    const { post, key, admins } = fresh();
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
    const hash = spyOn(Bun.password, "hash");
    try {
      const again = await post({ setupKey: key, username: "second", password: ACCOUNT.password });
      expect(again.status).toBe(409);
      expect(hash).not.toHaveBeenCalled();
      // Not even a wrong key or a cross-site request learns more than "done".
      expect((await post({ setupKey: "nope", ...ACCOUNT })).status).toBe(409);
      expect(hash).not.toHaveBeenCalled();
    } finally {
      hash.mockRestore();
    }
    expect((await admins()).map((admin) => admin.username)).toEqual([ACCOUNT.username]);
  });

  test("two racing setups: exactly one wins, the other gets 409", async () => {
    const { post, key, admins } = fresh();
    const answers = await Promise.all([
      post({ setupKey: key, username: "first", password: ACCOUNT.password }),
      post({ setupKey: key, username: "second", password: ACCOUNT.password }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(await admins()).toHaveLength(1);
  });

  test("the store itself refuses a second first admin, whoever asks", async () => {
    const { runtime, post, key, admins } = fresh();
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
    const exit = await runtime.runPromiseExit(
      Admins.use((all) => all.insertFirstAdmin("intruder", ACCOUNT.password)),
    );
    expect(exit._tag).toBe("Failure");
    expect(await admins()).toHaveLength(1);
  });

  test("a request from another site is refused, and the key stays good", async () => {
    const { post, key, admins } = fresh();
    const body = { setupKey: key, ...ACCOUNT };
    expect((await post(body, { origin: "http://evil.example" })).status).toBe(403);
    expect((await post(body, { origin: "" })).status).toBe(403);
    expect(await admins()).toEqual([]);
    expect((await post(body)).status).toBe(200);
  });

  test("a username or password that breaks the rules is refused with 422", async () => {
    const { post, key, admins } = fresh();
    const short = await post({ setupKey: key, username: "owner", password: "short" });
    expect(short.status).toBe(422);
    expect(JSON.stringify(await short.json())).toContain(String(PASSWORD.minLength));
    expect(
      (await post({ setupKey: key, username: "has space", password: ACCOUNT.password })).status,
    ).toBe(422);
    const long = await post({
      setupKey: key,
      username: "owner",
      password: "\u{1F600}".repeat(300),
    });
    expect(long.status).toBe(422);
    expect(await admins()).toEqual([]);
    // The key survives a refused attempt.
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });

  test("a flood of wrong keys and failed logins never blocks the right key", async () => {
    const limiter = new LoginLimiter();
    const { app, post, key, admins } = fresh({ loginLimiter: limiter });
    const floods = LOGIN_LIMITS.freeFailures * 6;
    // Wrong keys are answered at once, every time, whatever came before.
    for (let attempt = 0; attempt < floods; attempt += 1) {
      const wrong = await post({ setupKey: `not-it-${attempt}`, ...ACCOUNT });
      expect(wrong.status).toBe(403);
      expect(wrong.headers.get("retry-after")).toBeNull();
    }
    // Failed logins fill the login counters, global one included, until they throttle.
    const answers: number[] = [];
    for (let attempt = 0; attempt < floods; attempt += 1) {
      const login = await call(app, "/api/login", {
        method: "POST",
        origin: TEST_ORIGIN,
        body: { username: `nobody${attempt}`, password: "wrong password" },
      });
      answers.push(login.status);
    }
    expect(answers).toContain(401);
    expect(answers).toContain(429);
    expect(limiter.waitSeconds("owner")).toBeGreaterThan(0);
    // None of it touches what the key holder sees.
    expect((await post({ setupKey: "still-not-it", ...ACCOUNT })).status).toBe(403);
    const right = await post({ setupKey: key, ...ACCOUNT });
    expect(right.status).toBe(200);
    expect((await admins()).map((admin) => admin.username)).toEqual([ACCOUNT.username]);
  });

  test("a setup is turned away when the password checks are all busy", async () => {
    class Busy extends LoginLimiter {
      override begin(): boolean {
        return false;
      }
    }
    const { post, key, admins } = fresh({ setupChecks: new Busy() });
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(429);
    expect(await admins()).toEqual([]);
  });

  test("a flood of logins holding every login slot does not turn the key holder away", async () => {
    const limiter = new LoginLimiter();
    while (limiter.begin()) {
      // Fill the login cap: setups have a cap of their own.
    }
    const { post, key } = fresh({ loginLimiter: limiter });
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });

  test("the key is in the file with mode 0600, and the file goes with the setup", async () => {
    const { post, key, folder, setup } = fresh();
    const path = join(folder, SETUP_KEY_FILE);
    expect(setup.path).toBe(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await Bun.file(path).text()).toBe(`${key}\n`);
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
    expect(existsSync(path)).toBe(false);
  });

  test("a setup writes no key or password to the log", async () => {
    const { post, key } = fresh();
    await post({ setupKey: "zzz-not-it", ...ACCOUNT });
    await post({ setupKey: key, ...ACCOUNT });
    const logged = printed.join("\n");
    for (const secret of [key, "zzz-not-it", ACCOUNT.password])
      expect(logged).not.toContain(secret);
  });

  test("the setup route is not behind the caller check, as the guarded routes are", async () => {
    const { app, post, key } = fresh();
    expect((await call(app, "/api/keys")).status).toBe(401);
    expect((await post({ setupKey: key, ...ACCOUNT })).status).toBe(200);
  });
});
