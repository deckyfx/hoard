import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Layer, ManagedRuntime } from "effect";

import { SPEED_LIMIT } from "../../domain/Settings.ts";
import { createApp } from "../app.ts";
import { hostGuardLayer } from "../jobs/hostGuard.ts";
import { jobCoreLayer } from "../jobs/service.ts";
import { eventually, fakeEngine, fakeLookup } from "../jobs/testKit.testing.ts";
import {
  call,
  fakePlugins,
  fakeTools,
  memoryStorage,
  signIn,
  TEST_KEY,
  TEST_ORIGIN,
  testRuntime,
} from "../testing.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The app over fake jobs, and the admin's cookie with this server's Origin. */
const signedIn = async () => {
  const app = createApp(testRuntime());
  const admin = { cookie: await signIn(app), origin: TEST_ORIGIN };
  return { app, admin };
};

describe("settings", () => {
  test("start with no speed limit, and keep what the admin sets", async () => {
    const { app, admin } = await signedIn();
    expect(await (await call(app, "/api/settings", admin)).json()).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });

    const put = await call(app, "/api/settings", {
      method: "PATCH",
      body: { downloadSpeedLimit: 262_144 },
      ...admin,
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({
      downloadSpeedLimit: 262_144,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
    expect(await (await call(app, "/api/settings", admin)).json()).toEqual({
      downloadSpeedLimit: 262_144,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });

    const off = await call(app, "/api/settings", {
      method: "PATCH",
      body: { downloadSpeedLimit: null },
      ...admin,
    });
    expect(await off.json()).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
  });

  test("take limits from 1 KiB/s to 10 GiB/s, whole bytes only", async () => {
    const { app, admin } = await signedIn();
    const put = (downloadSpeedLimit: unknown) =>
      call(app, "/api/settings", { method: "PATCH", body: { downloadSpeedLimit }, ...admin });
    for (const good of [SPEED_LIMIT.min, SPEED_LIMIT.max]) {
      expect((await put(good)).status).toBe(200);
    }
    for (const bad of [SPEED_LIMIT.min - 1, SPEED_LIMIT.max + 1, 0, -5, 2048.5, "fast", true]) {
      expect([bad, (await put(bad)).status]).toEqual([bad, 422]);
    }
    expect(await (await call(app, "/api/settings", admin)).json()).toEqual({
      downloadSpeedLimit: SPEED_LIMIT.max,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
  });

  test("take 1 to 9 downloads at once, and change only what is sent", async () => {
    const { app, admin } = await signedIn();
    const patch = (body: object) => call(app, "/api/settings", { method: "PATCH", body, ...admin });
    for (const bad of [0, 10, 2.5, null, "many"]) {
      expect([bad, (await patch({ simultaneousDownloads: bad })).status]).toEqual([bad, 422]);
    }
    await patch({ downloadSpeedLimit: 65_536 });
    expect(await (await patch({ simultaneousDownloads: 9 })).json()).toEqual({
      downloadSpeedLimit: 65_536,
      simultaneousDownloads: 9,
      sortIntoFolders: true,
    });
    expect(await (await patch({ downloadSpeedLimit: null })).json()).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 9,
      sortIntoFolders: true,
    });
    // Nothing sent, nothing changed.
    expect(await (await patch({})).json()).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 9,
      sortIntoFolders: true,
    });
  });

  test("are for the admin only: a key gets 401, whatever its body", async () => {
    const { app } = await signedIn();
    expect((await call(app, "/api/settings", { key: TEST_KEY })).status).toBe(401);
    for (const body of [{ downloadSpeedLimit: 4096 }, { downloadSpeedLimit: "nonsense" }, {}]) {
      const put = await call(app, "/api/settings", { method: "PATCH", key: TEST_KEY, body });
      expect(put.status).toBe(401);
    }
    const apply = await call(app, "/api/settings/apply", { method: "POST", key: TEST_KEY });
    expect(apply.status).toBe(401);
    expect((await call(app, "/api/settings", { method: "PATCH", body: {} })).status).toBe(401);
  });

  test("refuse a signed-in change from another site", async () => {
    const { app, admin } = await signedIn();
    for (const origin of [undefined, "http://evil.example"]) {
      const extra = origin ? { origin } : {};
      const put = await call(app, "/api/settings", {
        method: "PATCH",
        body: { downloadSpeedLimit: 4096 },
        cookie: admin.cookie,
        ...extra,
      });
      expect(put.status).toBe(403);
      const apply = await call(app, "/api/settings/apply", {
        method: "POST",
        cookie: admin.cookie,
        ...extra,
      });
      expect(apply.status).toBe(403);
    }
    expect(await (await call(app, "/api/settings", admin)).json()).toEqual({
      downloadSpeedLimit: null,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });
  });
});

describe("applying settings", () => {
  test("restarts the running downloads with the new limit, and says how many", async () => {
    const downloadDir = mkdtempSync(join(tmpdir(), "hoard-apply-"));
    cleanups.push(() => rmSync(downloadDir, { recursive: true, force: true }));
    const engine = fakeEngine();
    const runtime = ManagedRuntime.make(
      jobCoreLayer({ downloadDir, secret: "apply-secret-apply-secret-apply" }).pipe(
        Layer.provide(engine.layer),
        Layer.provideMerge(fakeLookup().layer),
        Layer.provide(hostGuardLayer([], async () => ["93.184.216.34"])),
        Layer.provideMerge(memoryStorage),
        Layer.merge(Layer.merge(fakeTools(), fakePlugins())),
      ),
    );
    cleanups.push(() => runtime.dispose());
    const app = createApp(runtime);
    const admin = { cookie: await signIn(app), origin: TEST_ORIGIN };
    const add = async (name: string): Promise<string> => {
      const body = { url: `http://files.example/${name}` };
      const response = await call(app, "/api/jobs", { method: "POST", key: TEST_KEY, body });
      return ((await response.json()) as { id: string }).id;
    };
    // One at a time, so the second download waits.
    await call(app, "/api/settings", {
      method: "PATCH",
      body: { simultaneousDownloads: 1 },
      ...admin,
    });
    const running = await add("a");
    await add("b");
    await eventually(() => engine.running.has(running));
    expect(engine.started.map((job) => job.speedLimit)).toEqual([null]);

    await call(app, "/api/settings", {
      method: "PATCH",
      body: { downloadSpeedLimit: 65_536 },
      ...admin,
    });
    const applied = await call(app, "/api/settings/apply", { method: "POST", ...admin });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toEqual({ restarted: 1 });
    await eventually(() => engine.started.length === 2);
    expect(engine.started.map((job) => [job.jobId, job.speedLimit])).toEqual([
      [running, null],
      [running, 65_536],
    ]);
  });
});
