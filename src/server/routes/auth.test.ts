import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Context, Effect, Layer, ManagedRuntime, Stream } from "effect";

import { PASSWORD } from "../../domain/Auth.ts";
import { type Job, LIMITS } from "../../domain/Job.ts";
import { createApp } from "../app.ts";
import { LOGIN_LIMITS, LoginLimiter } from "../auth/limits.ts";
import { openDatabase } from "../db/database.ts";
import { type Storage, storageContext, storageLayer } from "../db/index.ts";
import { Admins } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Jobs } from "../ports/Jobs.ts";
import {
  type Call,
  call,
  fakePlugins,
  fakeTools,
  logText,
  memoryDatabase,
  memoryStorage,
  signIn,
  TEST_ADMIN,
  TEST_KEY,
  TEST_ORIGIN,
  TEST_OTHER_KEY,
  testRuntime,
} from "../testing.ts";
import { fakeLookup } from "../jobs/testKit.testing.ts";

type App = ReturnType<typeof createApp>;

/** `POST /api/login` with `credentials`. */
const login = (app: App, credentials: object = TEST_ADMIN, extra: Call = {}) =>
  call(app, "/api/login", { method: "POST", origin: TEST_ORIGIN, body: credentials, ...extra });

const JOB = { url: "https://example.com/a.iso", cookies: [] };

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("GET /api/auth", () => {
  test("says whether an admin exists, without a sign-in", async () => {
    const directory = mkdtempSync(join(tmpdir(), "hoard-auth-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const empty = testRuntime(storageLayer(join(directory, "db")));
    expect(await (await call(createApp(empty), "/api/auth")).json()).toEqual({
      adminConfigured: false,
    });
    await empty.dispose();
    expect(await (await call(createApp(testRuntime()), "/api/auth")).json()).toEqual({
      adminConfigured: true,
    });
  });
});

describe("POST /api/login", () => {
  test("sets an HttpOnly, SameSite=Strict cookie for /api, Secure only over HTTPS", async () => {
    const app = createApp(testRuntime());
    const plain = await login(app);
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({ username: TEST_ADMIN.username });
    const cookie = plain.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^hoard_session=hs_[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Path=/api");
    expect(cookie).not.toContain("Secure");

    const direct = await login(app, TEST_ADMIN, {
      url: "https://hoard.test",
      origin: "https://hoard.test",
    });
    expect(direct.headers.get("set-cookie")).toContain("Secure");
    const proxied = await login(app, TEST_ADMIN, { headers: { "x-forwarded-proto": "https" } });
    expect(proxied.headers.get("set-cookie")).toContain("Secure");
  });

  test("answers an unknown user and a wrong password alike, and logs neither name", async () => {
    const app = createApp(testRuntime());
    const warn = console.warn;
    const logged: unknown[][] = [];
    console.warn = (...args: unknown[]) => void logged.push(args);
    try {
      const wrong = await login(app, { username: TEST_ADMIN.username, password: "wrong pass" });
      const unknown = await login(app, { username: "nobody-here", password: TEST_ADMIN.password });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(await wrong.json()).toEqual(await unknown.json());
      expect(wrong.headers.get("set-cookie")).toBeNull();
    } finally {
      console.warn = warn;
    }
    expect(logged).toHaveLength(2);
    expect(logText(logged)).not.toMatch(/owner|nobody-here|wrong pass/);
  });

  test("refuses a password over the byte limit like a wrong one, before hashing it", async () => {
    const app = createApp(testRuntime());
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const verify = spyOn(Bun.password, "verify");
    try {
      const wrong = await login(app, { username: TEST_ADMIN.username, password: "wrong pass" });
      const answer = await wrong.json();
      const checked = verify.mock.calls.length;
      // 300 characters, so the body's character limit lets it through; 1200 bytes.
      const long = "\u{1F600}".repeat(300);
      expect(Buffer.byteLength(long)).toBeGreaterThan(PASSWORD.maxBytes);
      const attempts = [];
      for (let i = 0; i < LOGIN_LIMITS.freeFailures + 3; i += 1) {
        attempts.push(await login(app, { username: TEST_ADMIN.username, password: long }));
      }
      for (const attempt of attempts) {
        expect(attempt.status).toBe(401);
        expect(await attempt.json()).toEqual(answer);
        expect(attempt.headers.get("set-cookie")).toBeNull();
      }
      // Never hashed, and not counted: the right password still signs in at once.
      expect(verify.mock.calls.length).toBe(checked);
      expect((await login(app)).status).toBe(200);
      // The limit is in bytes: exactly 1024 is checked (and fails as a wrong password).
      const edge = await login(app, { username: TEST_ADMIN.username, password: "a".repeat(1024) });
      expect(edge.status).toBe(401);
      expect(verify.mock.calls.length).toBe(checked + 2);
    } finally {
      verify.mockRestore();
      warn.mockRestore();
    }
  });

  test("refuses a sign-in from another origin or without one", async () => {
    const app = createApp(testRuntime());
    expect((await login(app, TEST_ADMIN, { origin: "http://evil.localhost" })).status).toBe(403);
    const bare = await call(app, "/api/login", { method: "POST", body: TEST_ADMIN });
    expect(bare.status).toBe(403);
  });

  test("backs off after five failures in a row, also for the right password", async () => {
    let now = 1_000_000;
    const app = createApp(testRuntime(), { loginLimiter: new LoginLimiter(() => now) });
    const wrong = { username: TEST_ADMIN.username, password: "wrong pass" };
    for (let i = 0; i < LOGIN_LIMITS.freeFailures; i += 1) {
      expect((await login(app, wrong)).status).toBe(401);
    }
    const waiting = await login(app);
    expect(waiting.status).toBe(429);
    expect(waiting.headers.get("retry-after")).toBe("2");
    // The global counter holds every other username back too.
    expect((await login(app, { ...wrong, username: "someone" })).status).toBe(429);

    now += 2000;
    expect((await login(app)).status).toBe(200);
    // A success resets it.
    expect((await login(app, wrong)).status).toBe(401);
  });
});

describe("LoginLimiter", () => {
  test("doubles the wait up to 15 minutes", () => {
    let now = 0;
    const limiter = new LoginLimiter(() => now);
    const waits: number[] = [];
    for (let i = 0; i < 16; i += 1) {
      limiter.failed("owner");
      waits.push(limiter.waitSeconds("owner"));
      now += 1_000_000_000;
    }
    expect(waits.slice(0, 7)).toEqual([0, 0, 0, 0, 2, 4, 8]);
    expect(waits.at(-1)).toBe(LOGIN_LIMITS.maxWaitSeconds);
  });

  test("lets only two passwords be checked at once", () => {
    const limiter = new LoginLimiter();
    expect([limiter.begin(), limiter.begin(), limiter.begin()]).toEqual([true, true, false]);
    limiter.end();
    expect(limiter.begin()).toBe(true);
  });
});

describe("callers", () => {
  test("GET /api/me names the key or the admin", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    expect(await (await call(app, "/api/me", { key: TEST_KEY })).json()).toEqual({
      kind: "key",
      name: "laptop",
    });
    expect(await (await call(app, "/api/me", { cookie })).json()).toEqual({
      kind: "admin",
      username: TEST_ADMIN.username,
    });
    // A request with a key is judged by the key alone.
    expect(await (await call(app, "/api/me", { key: TEST_KEY, cookie })).json()).toMatchObject({
      kind: "key",
    });
    expect((await call(app, "/api/me", { key: "hk_unknown", cookie })).status).toBe(401);
    expect((await call(app, "/api/me", { cookie: "hoard_session=hs_unknown" })).status).toBe(401);
  });

  test("a signed-in change needs this server's Origin; a key needs none", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const post = (extra: Call) => call(app, "/api/jobs", { method: "POST", body: JOB, ...extra });

    expect((await post({ cookie })).status).toBe(403);
    expect((await post({ cookie, origin: "null" })).status).toBe(403);
    expect((await post({ cookie, origin: "http://other.localhost" })).status).toBe(403);
    expect((await post({ cookie, origin: "https://localhost" })).status).toBe(200);
    const created = await post({ cookie, origin: TEST_ORIGIN });
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ createdBy: "dashboard", createdByKeyId: null });

    const byKey = await post({ key: TEST_KEY });
    expect(await byKey.json()).toMatchObject({ createdBy: "laptop", createdByKeyId: 1 });
    // Reading needs no Origin.
    expect((await call(app, "/api/jobs", { cookie })).status).toBe(200);
  });

  test("behind a proxy the Origin is compared with X-Forwarded-Host", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const proxied = {
      method: "POST",
      body: JOB,
      cookie,
      url: "http://127.0.0.1:3000",
      headers: { "x-forwarded-host": "hoard.example.org" },
    };
    expect(
      (await call(app, "/api/jobs", { ...proxied, origin: "https://hoard.example.org" })).status,
    ).toBe(200);
    expect(
      (await call(app, "/api/jobs", { ...proxied, origin: "https://app.example.org" })).status,
    ).toBe(403);
  });

  test("the port counts: a proxy on a non-default port must forward it", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const post = (origin: string, forwardedHost: string) =>
      call(app, "/api/jobs", {
        method: "POST",
        body: JOB,
        cookie,
        origin,
        url: "http://127.0.0.1:3000",
        headers: { "x-forwarded-host": forwardedHost },
      });
    const origin = "http://hoard.example.org:8080";
    expect((await post(origin, "hoard.example.org:8080")).status).toBe(200);
    // A proxy that drops the port (nginx `$host`) is refused: another port is another origin.
    expect((await post(origin, "hoard.example.org")).status).toBe(403);
    expect((await post(origin, "hoard.example.org:9090")).status).toBe(403);
    // The first of several forwarded hosts, and a different case, still match.
    expect((await post(origin, "Hoard.Example.org:8080, internal:3000")).status).toBe(200);
    // Default ports are the same with or without the number.
    expect((await post("https://hoard.example.org:443", "hoard.example.org")).status).toBe(200);
    expect((await post("https://hoard.example.org", "hoard.example.org:443")).status).toBe(200);
    expect((await post("http://hoard.example.org", "hoard.example.org:80")).status).toBe(200);
    expect((await post("https://hoard.example.org", "hoard.example.org:80")).status).toBe(403);
  });

  test("without a proxy the request's own host and port are compared", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const post = (origin: string) =>
      call(app, "/api/jobs", {
        method: "POST",
        body: JOB,
        cookie,
        origin,
        url: "http://hoard.lan:8080",
      });
    expect((await post("http://hoard.lan:8080")).status).toBe(200);
    expect((await post("http://hoard.lan")).status).toBe(403);
  });
});

describe("the Authorization header", () => {
  test("only a Bearer scheme, in any case, names a key", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    for (const scheme of ["Bearer", "BEARER", "bearer", "BeArEr"]) {
      const headers = { authorization: `${scheme} ${TEST_KEY}` };
      expect(await (await call(app, "/api/me", { headers })).json()).toMatchObject({ kind: "key" });
      // The key wins over a cookie that rides along, and needs no Origin.
      const both = await call(app, "/api/me", { headers, cookie });
      expect(await both.json()).toMatchObject({ kind: "key", name: "laptop" });
    }
  });

  test("another scheme, such as a proxy's Basic auth, is ignored: the cookie decides", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const headers = { authorization: `Basic ${btoa("proxy-user:proxy-pass")}` };
    const post = (extra: Call) =>
      call(app, "/api/jobs", { method: "POST", body: JOB, headers, ...extra });

    expect(await (await call(app, "/api/me", { headers, cookie })).json()).toMatchObject({
      kind: "admin",
    });
    expect(
      await (
        await call(app, "/api/me", { headers: { authorization: "basic abc" }, cookie })
      ).json(),
    ).toMatchObject({ kind: "admin" });
    // Not a way round the Origin check: the cookie's rule still applies.
    expect((await post({ cookie })).status).toBe(403);
    expect((await post({ cookie, origin: "http://other.localhost" })).status).toBe(403);
    expect((await post({ cookie, origin: TEST_ORIGIN })).status).toBe(200);
    // Without a cookie it is simply nobody, and says so as for any missing sign-in.
    const nobody = await call(app, "/api/me", { headers });
    expect(nobody.status).toBe(401);
    expect(await nobody.json()).toMatchObject({ detail: expect.stringContaining("Sign in") });
    // A scheme that only starts like Bearer is another scheme.
    const lookalike = { authorization: `Bearerx ${TEST_KEY}` };
    expect((await call(app, "/api/me", { headers: lookalike, cookie })).status).toBe(200);
    expect((await call(app, "/api/me", { headers: lookalike })).status).toBe(401);
  });

  test("an empty header, or Bearer with no token, is a failed key, never the cookie", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    for (const authorization of ["", "Bearer", "Bearer ", "bearer   "]) {
      const headers = { authorization };
      expect((await call(app, "/api/me", { headers, cookie })).status).toBe(401);
      // No Origin and a good cookie: still refused as a key, not let through as the admin.
      const post = await call(app, "/api/jobs", {
        method: "POST",
        body: JOB,
        headers,
        cookie,
        origin: TEST_ORIGIN,
      });
      expect(post.status).toBe(401);
      expect(
        (await call(app, "/api/jobs", { method: "POST", body: JOB, headers, cookie })).status,
      ).toBe(401);
      expect((await call(app, "/api/logout", { method: "POST", headers, cookie })).status).toBe(
        401,
      );
    }
    expect((await call(app, "/api/me", { cookie })).status).toBe(200);
  });

  test("a Basic header does not stop the dashboard's sign-out", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const headers = { authorization: "Basic cHJveHk6cHJveHk=" };
    const out = await call(app, "/api/logout", {
      method: "POST",
      headers,
      cookie,
      origin: TEST_ORIGIN,
    });
    expect(out.status).toBe(200);
    expect((await call(app, "/api/me", { cookie })).status).toBe(401);
  });
});

describe("keys", () => {
  test("only the admin session may list, make and delete keys", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const admin = { cookie, origin: TEST_ORIGIN };

    const listedByKey = await call(app, "/api/keys", { key: TEST_KEY });
    expect(listedByKey.status).toBe(401);
    expect(await listedByKey.json()).toMatchObject({ detail: expect.stringContaining("admin") });
    const madeByKey = await call(app, "/api/keys", {
      method: "POST",
      key: TEST_KEY,
      body: { name: "x" },
    });
    expect(madeByKey.status).toBe(401);
    expect((await call(app, "/api/keys/desktop", { method: "DELETE", key: TEST_KEY })).status).toBe(
      401,
    );
    // A key's own Bearer header wins over a cookie that rides along.
    expect((await call(app, "/api/keys", { key: TEST_KEY, cookie })).status).toBe(401);

    const made = await call(app, "/api/keys", {
      method: "POST",
      body: { name: "phone" },
      ...admin,
    });
    expect(made.status).toBe(200);
    const { secret, key } = await made.json();
    expect(secret).toMatch(/^hk_/);
    expect(key).toMatchObject({ name: "phone", lastUsedAt: null });
    // A key is deleted, never kept as revoked: the list has no such field.
    expect(key).not.toHaveProperty("revokedAt");
    expect((await call(app, "/api/me", { key: secret })).status).toBe(200);

    const again = await call(app, "/api/keys", {
      method: "POST",
      body: { name: "phone" },
      ...admin,
    });
    expect(again.status).toBe(409);
    const badName = await call(app, "/api/keys", {
      method: "POST",
      body: { name: "a b" },
      ...admin,
    });
    expect(badName.status).toBe(422);
    const crossSite = await call(app, "/api/keys", {
      method: "POST",
      body: { name: "evil" },
      cookie,
    });
    expect(crossSite.status).toBe(403);

    const listed = await (await call(app, "/api/keys", { cookie })).json();
    expect(listed.map((each: { name: string }) => each.name)).toEqual([
      "laptop",
      "desktop",
      "phone",
    ]);
    expect(JSON.stringify(listed)).not.toContain("hk_");

    expect((await call(app, "/api/keys/phone", { method: "DELETE", cookie })).status).toBe(403);
    const deleted = await call(app, "/api/keys/phone", { method: "DELETE", ...admin });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ id: key.id, name: "phone" });
    expect((await call(app, "/api/me", { key: secret })).status).toBe(401);
    expect((await call(app, "/api/keys/phone", { method: "DELETE", ...admin })).status).toBe(404);
    // Gone from the list, not kept as revoked; its name is free again.
    const after = await (await call(app, "/api/keys", { cookie })).json();
    expect(after.map((each: { name: string }) => each.name)).toEqual(["laptop", "desktop"]);
    const remade = await call(app, "/api/keys", {
      method: "POST",
      body: { name: "phone" },
      ...admin,
    });
    expect(remade.status).toBe(200);
    expect((await remade.json()).key.id).toBeGreaterThan(key.id);
  });
});

describe("key routes check the caller before the body", () => {
  test("a key gets 401 for a body that fails validation, the admin 422, and /api/me stays open", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const admin = { cookie, origin: TEST_ORIGIN };
    for (const body of [{}, { name: "a b" }, { name: 7 }]) {
      const byKey = await call(app, "/api/keys", { method: "POST", key: TEST_KEY, body });
      expect(byKey.status).toBe(401);
      expect(await byKey.json()).toMatchObject({ error: "Unauthorized" });
    }
    // Nobody at all.
    expect((await call(app, "/api/keys", { method: "POST", body: {} })).status).toBe(401);
    // A cross-site cookie is refused before the body, too.
    expect((await call(app, "/api/keys", { method: "POST", cookie, body: {} })).status).toBe(403);
    expect((await call(app, "/api/keys", { method: "POST", body: {}, ...admin })).status).toBe(422);
    const made = await call(app, "/api/keys", { method: "POST", body: { name: "ok" }, ...admin });
    expect(made.status).toBe(200);
    expect((await call(app, "/api/me", { key: TEST_KEY })).status).toBe(200);
  });
});

describe("POST /api/logout", () => {
  test("ends the session and clears the cookie", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const out = await call(app, "/api/logout", { method: "POST", cookie, origin: TEST_ORIGIN });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call(app, "/api/me", { cookie })).status).toBe(401);
    // Signing out twice is harmless.
    expect(
      (await call(app, "/api/logout", { method: "POST", cookie, origin: TEST_ORIGIN })).status,
    ).toBe(200);
  });

  test("refuses a key, and a cross-site request", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    expect((await call(app, "/api/logout", { method: "POST", key: TEST_KEY })).status).toBe(401);
    expect((await call(app, "/api/logout", { method: "POST", cookie })).status).toBe(403);
    expect((await call(app, "/api/me", { cookie })).status).toBe(200);
  });

  test("a cross-site request never clears the cookie, with a session or without", async () => {
    const app = createApp(testRuntime());
    const cookie = await signIn(app);
    const other = { method: "POST", origin: "http://evil.localhost" };
    for (const extra of [{ cookie }, {}]) {
      const response = await call(app, "/api/logout", { ...other, ...extra });
      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    const bare = await call(app, "/api/logout", { method: "POST" });
    expect(bare.status).toBe(403);
    expect(bare.headers.get("set-cookie")).toBeNull();
    expect((await call(app, "/api/me", { cookie })).status).toBe(200);
    // The same site, with nothing to sign out of, still succeeds and clears.
    const same = await call(app, "/api/logout", { method: "POST", origin: TEST_ORIGIN });
    expect(same.status).toBe(200);
    expect(same.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("progress streams of a session", () => {
  const job: Job = {
    id: "j1",
    url: "https://example.com/a",
    engine: "aria2",
    media: null,
    fileName: null,
    state: "downloading",
    category: "other",
    folder: "",
    sizeBytes: null,
    doneBytes: 0,
    speedBps: 0,
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    createdBy: "dashboard",
    createdByKeyId: null,
    queuePosition: 1,
  };
  /**
   * A job that never changes, over `storage`. The recheck is slow unless given,
   * so only the signal can end a stream fast.
   */
  const fixtureOver = (
    storage: Layer.Layer<Storage>,
    recheckMillis = 60_000,
    maxFailedRechecks?: number,
  ) => {
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        storage,
        fakeTools(),
        fakePlugins(),
        fakeLookup().layer,
        Layer.succeed(Jobs, {
          create: () => Effect.die("unused"),
          get: () => Effect.succeed(job),
          log: () => Effect.succeed([]),
          list: Effect.succeed([job]),
          pause: () => Effect.die("unused"),
          resume: () => Effect.die("unused"),
          remove: () => Effect.die("unused"),
          restartRunning: () => Effect.die("unused"),
          move: () => Effect.die("unused"),
          setCategory: () => Effect.die("unused"),
          settingsChanged: Effect.void,
          watch: () => Stream.succeed(job).pipe(Stream.concat(Stream.never)),
        }),
      ),
    );
    cleanups.push(() => runtime.dispose());
    return {
      runtime,
      app: createApp(runtime, {
        recheckMillis,
        ...(maxFailedRechecks === undefined ? {} : { maxFailedRechecks }),
      }),
    };
  };
  const fixture = () => fixtureOver(memoryStorage).app;

  /** Opens a stream and reads its first event. */
  const watch = async (app: App, extra: Call) => {
    const response = await call(app, "/api/jobs/j1/events", extra);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read();
    return reader;
  };

  /** Whether the stream ends within a second. */
  const endsSoon = (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    Promise.race([
      (async () => {
        while (!(await reader.read()).done) continue;
        return true;
      })(),
      Bun.sleep(1000).then(() => false),
    ]);

  /** Whether the stream is still open after a moment. */
  const stillOpen = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    (await Promise.race([reader.read().then(() => "read"), Bun.sleep(150).then(() => "open")])) ===
    "open";

  test("logout closes the session's streams at once, and no other caller's", async () => {
    const app = fixture();
    const cookie = await signIn(app);
    const other = await signIn(app);
    const mine = await watch(app, { cookie });
    const theirs = await watch(app, { cookie: other });
    const keys = await watch(app, { key: TEST_KEY });
    await call(app, "/api/logout", { method: "POST", cookie, origin: TEST_ORIGIN });
    expect(await endsSoon(mine)).toBe(true);
    // The other session's stream and the key's stream stay open: nothing more is read.
    expect(await stillOpen(theirs)).toBe(true);
    expect(await stillOpen(keys)).toBe(true);
    await Promise.all([theirs.cancel(), keys.cancel()]);
  });

  test("deleting a key from the dashboard closes its streams at once, and no other key's", async () => {
    const app = fixture();
    const cookie = await signIn(app);
    const reader = await watch(app, { key: TEST_KEY });
    const other = await watch(app, { key: TEST_OTHER_KEY });
    const deleted = await call(app, "/api/keys/laptop", {
      method: "DELETE",
      cookie,
      origin: TEST_ORIGIN,
    });
    expect(deleted.status).toBe(200);
    expect(await endsSoon(reader)).toBe(true);
    expect(await stillOpen(other)).toBe(true);
    await other.cancel();
  });

  test("counts streams per session", async () => {
    const app = fixture();
    const cookie = await signIn(app);
    const readers = [];
    for (let i = 0; i < LIMITS.streamsPerCaller; i += 1) readers.push(await watch(app, { cookie }));
    expect((await call(app, "/api/jobs/j1/events", { cookie })).status).toBe(429);
    const another = await watch(app, { cookie: await signIn(app) });
    await Promise.all([...readers, another].map((reader) => reader.cancel()));
  });
  test("a failed request logs its kind and never what the error quotes", async () => {
    const broken = Layer.effectContext(
      Effect.acquireRelease(Effect.sync(memoryDatabase), (sqlite) =>
        Effect.sync(() => sqlite.close(true)),
      ).pipe(
        Effect.map((sqlite) => {
          const context = storageContext(sqlite);
          const keys = Context.get(context, ApiKeys);
          return Context.add(context, ApiKeys, {
            ...keys,
            authenticate: (secret) => Effect.die(new Error(`SQLITE_BUSY while checking ${secret}`)),
          });
        }),
      ),
    );
    const { app } = fixtureOver(broken);
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      const response = await call(app, "/api/me", { key: TEST_KEY });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "InternalError", detail: "Unexpected error" });
    } finally {
      error.mockRestore();
    }
    expect(logText(logged)).toContain("Request failed: /api/me Error");
    expect(logText(logged)).not.toContain(TEST_KEY);
    expect(logText(logged)).not.toContain("SQLITE_BUSY");
  });

  test("a few failed recheck rounds do not stop the recheck", async () => {
    let mode: "ok" | "die" | "throw" = "ok";
    let broken = 0;
    const flaky = Layer.effectContext(
      Effect.acquireRelease(Effect.sync(memoryDatabase), (sqlite) =>
        Effect.sync(() => sqlite.close(true)),
      ).pipe(
        Effect.map((sqlite) => {
          const context = storageContext(sqlite);
          const keys = Context.get(context, ApiKeys);
          return Context.add(context, ApiKeys, {
            ...keys,
            authenticate: (secret) =>
              Effect.suspend(() => {
                if (mode === "die") {
                  broken += 1;
                  return Effect.die(new Error(`SQLITE_BUSY while checking ${secret}`));
                }
                if (mode === "throw") {
                  broken += 1;
                  throw new Error(`disk I/O error near ${secret}`);
                }
                return keys.authenticate(secret);
              }),
          });
        }),
      ),
    );
    // Far above the few failed rounds in a row here: only the next test closes on them.
    const { app, runtime } = fixtureOver(flaky, 20, 1000);
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      const reader = await watch(app, { key: TEST_KEY });
      for (const next of ["die", "throw"] as const) {
        const before = broken;
        mode = next;
        while (broken < before + 2) await Bun.sleep(5);
        // Could not check: still valid, and still being rechecked.
        expect(await stillOpen(reader)).toBe(true);
      }
      mode = "ok";
      await Bun.sleep(60);
      expect(await stillOpen(reader)).toBe(true);

      // A delete from another process after the failures still ends it.
      mode = "die";
      const before = broken;
      while (broken < before + 1) await Bun.sleep(5);
      mode = "ok";
      await runtime.runPromise(ApiKeys.use((keys) => keys.remove("laptop")));
      expect(await endsSoon(reader)).toBe(true);
    } finally {
      error.mockRestore();
    }
    expect(logged.length).toBeGreaterThan(0);
    expect(logText(logged)).toContain("Stream recheck failed");
    expect(logText(logged)).not.toContain(TEST_KEY);
  });

  test("storage that keeps failing closes the stream after the limit, and a good round resets it", async () => {
    let mode: "ok" | "die" = "die";
    let broken = 0;
    const flaky = Layer.effectContext(
      Effect.acquireRelease(Effect.sync(memoryDatabase), (sqlite) =>
        Effect.sync(() => sqlite.close(true)),
      ).pipe(
        Effect.map((sqlite) => {
          const context = storageContext(sqlite);
          const keys = Context.get(context, ApiKeys);
          return Context.add(context, ApiKeys, {
            ...keys,
            authenticate: (secret) =>
              Effect.suspend(() => {
                if (mode === "ok") return keys.authenticate(secret);
                broken += 1;
                return Effect.die(new Error(`SQLITE_BUSY while checking ${secret}`));
              }),
          });
        }),
      ),
    );
    const limit = 6;
    const logged: unknown[][] = [];
    const error = spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
    try {
      // The request itself authenticates once, before any recheck.
      mode = "ok";
      const { app } = fixtureOver(flaky, 15, limit);
      const reader = await watch(app, { key: TEST_KEY });
      // Some failed rounds, below the limit, then a good one: the count starts again.
      mode = "die";
      while (broken < limit - 2) await Bun.sleep(1);
      mode = "ok";
      await Bun.sleep(60);
      expect(await stillOpen(reader)).toBe(true);
      // The count is reset: as many failures again still do not close it.
      broken = 0;
      mode = "die";
      while (broken < limit - 2) await Bun.sleep(1);
      mode = "ok";
      await Bun.sleep(60);
      expect(await stillOpen(reader)).toBe(true);
      // Failing for good closes it.
      mode = "die";
      expect(await endsSoon(reader)).toBe(true);
      expect(broken).toBeGreaterThanOrEqual(limit);
    } finally {
      error.mockRestore();
    }
    const text = logText(logged);
    expect(text).toContain(`closing the stream`);
    expect(text.match(/closing the stream/g)).toHaveLength(1);
    expect(text).not.toContain(TEST_KEY);
    expect(text).not.toContain("SQLITE_BUSY");
  });

  test("a recheck never renews a session; a request after the renewal interval does", async () => {
    let sqlite: ReturnType<typeof memoryDatabase> | undefined;
    const capturing = Layer.effectContext(
      Effect.acquireRelease(
        Effect.sync(() => {
          sqlite = memoryDatabase();
          return sqlite;
        }),
        (database) => Effect.sync(() => database.close(true)),
      ).pipe(Effect.map(storageContext)),
    );
    const { app } = fixtureOver(capturing, 15);
    const database = () => {
      if (!sqlite) throw new Error("no database yet");
      return sqlite;
    };
    const expiry = () =>
      database().query<{ expires_at: string }, []>("SELECT expires_at FROM sessions").get()
        ?.expires_at;
    const cookie = await signIn(app);
    const reader = await watch(app, { cookie });

    // Less than 29 days left: any normal request would renew it now.
    const old = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    database().run("UPDATE sessions SET expires_at = ?", [old]);
    // Several recheck rounds go by.
    await Bun.sleep(120);
    expect(await stillOpen(reader)).toBe(true);
    expect(expiry()).toBe(old);
    await reader.cancel();

    const renewing = await call(app, "/api/me", { cookie });
    expect(renewing.status).toBe(200);
    expect(renewing.headers.get("set-cookie")).toContain("hoard_session=");
    expect(Date.parse(expiry() ?? "")).toBeGreaterThan(Date.parse(old) + 15 * 24 * 60 * 60 * 1000);
  });
});

/** The command line is another process: it has its own connection to the same file. */
describe("progress streams and a second connection to the database", () => {
  /** A server over a database file, and a second connection to it, as `hoard` run beside it has. */
  const shared = async () => {
    const directory = mkdtempSync(join(tmpdir(), "hoard-auth-shared-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "db");
    const { app, runtime } = fixtureOverFile(path);
    const secret = (await runtime.runPromise(ApiKeys.use((keys) => keys.create("cli-made"))))
      .secret;
    await runtime.runPromise(
      Admins.use((admins) => admins.set(TEST_ADMIN.username, TEST_ADMIN.password)),
    );
    const second = openDatabase(path);
    cleanups.push(() => second.close(true));
    const other = storageContext(second);
    /** Runs a store call on the second connection only. */
    const cli = <A, E>(use: Effect.Effect<A, E, ApiKeys | Admins>) =>
      Effect.runPromise(use.pipe(Effect.provideContext(other)));
    return { app, secret, cli };
  };

  const fixtureOverFile = (path: string) => {
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        storageLayer(path),
        fakeTools(),
        fakePlugins(),
        fakeLookup().layer,
        Layer.succeed(Jobs, {
          create: () => Effect.die("unused"),
          get: () => Effect.succeed(streamJob),
          log: () => Effect.succeed([]),
          list: Effect.succeed([streamJob]),
          pause: () => Effect.die("unused"),
          resume: () => Effect.die("unused"),
          remove: () => Effect.die("unused"),
          restartRunning: () => Effect.die("unused"),
          move: () => Effect.die("unused"),
          setCategory: () => Effect.die("unused"),
          settingsChanged: Effect.void,
          watch: () => Stream.succeed(streamJob).pipe(Stream.concat(Stream.never)),
        }),
      ),
    );
    cleanups.push(() => runtime.dispose());
    return { runtime, app: createApp(runtime, { recheckMillis: 30 }) };
  };

  const streamJob: Job = {
    id: "j1",
    url: "https://example.com/a",
    engine: "aria2",
    media: null,
    fileName: null,
    state: "downloading",
    category: "other",
    folder: "",
    sizeBytes: null,
    doneBytes: 0,
    speedBps: 0,
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    createdBy: "dashboard",
    createdByKeyId: null,
    queuePosition: 1,
  };

  /** Opens a stream, reads its first event, and waits for the end. */
  const closesSoon = async (app: App, extra: Call, end: () => Promise<unknown>) => {
    const response = await call(app, "/api/jobs/j1/events", extra);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read();
    const closed = (async () => {
      while (!(await reader.read()).done) continue;
      return true;
    })();
    await Bun.sleep(100);
    await end();
    return Promise.race([closed, Bun.sleep(2000).then(() => false)]);
  };

  test("a key deleted on the other connection ends its stream within the recheck", async () => {
    const { app, secret, cli } = await shared();
    expect(
      await closesSoon(app, { key: secret }, () =>
        cli(ApiKeys.use((keys) => keys.remove("cli-made"))),
      ),
    ).toBe(true);
  });

  test("a password reset on the other connection ends the session's stream", async () => {
    const { app, cli } = await shared();
    const cookie = await signIn(app);
    expect(
      await closesSoon(app, { cookie }, () =>
        cli(Admins.use((admins) => admins.set(TEST_ADMIN.username, "a brand new password"))),
      ),
    ).toBe(true);
  });
});
