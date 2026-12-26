import { dirname, join } from "node:path";

import { Effect, Layer, ManagedRuntime } from "effect";

import { LIMITS } from "../domain/Job.ts";
import { envConfig } from "../env-config.ts";
import { createApp } from "./app.ts";
import { assertStoredCookiesReadable, resolveSecret, SECRET_FILE } from "./auth/secret-file.ts";
import { SetupKey, settleSetupKey } from "./auth/setup-key.ts";
import { runCommand } from "./cli/index.ts";
import { readPassword } from "./cli/password.ts";
import { checkHealth, entryOf, handleStopSignals, USAGE } from "./cli/standalone.ts";
import { storageLayer } from "./db/index.ts";
import { jobsLayer } from "./jobs/index.ts";
import { ytdlpFromToolPaths } from "./engines/ytdlp.ts";
import { Admins } from "./ports/Admins.ts";
import { Plugins } from "./ports/Plugins.ts";
import { ToolPaths } from "./ports/ToolPaths.ts";
import { pluginsLayer } from "./plugins/service.ts";
import { toolLocation } from "./tools/paths.ts";
import { locator, toolsLayer } from "./tools/service.ts";
import { ARIA2 } from "./tools/specs.ts";

/**
 * `hoard` serves; `hoard key …` and `hoard admin …` manage access and exit; `hoard healthcheck`
 * and `hoard help` need no database either. Only serving needs the secret, so the commands
 * never read or make it.
 */
const main = async (args: ReadonlyArray<string>): Promise<void> => {
  const entry = entryOf(args);
  if (entry.kind === "help") return console.log(USAGE);
  if (entry.kind === "unknown") {
    console.error(`${entry.reason}\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  if (entry.kind === "healthcheck") {
    // The only output is the reason it failed, so a container log stays quiet.
    const unhealthy = await checkHealth(envConfig.SERVER_PORT);
    if (unhealthy !== null) {
      console.error(`unhealthy: ${unhealthy}`);
      process.exitCode = 1;
    }
    return;
  }

  const storage = storageLayer(envConfig.DATABASE_PATH);
  if (entry.kind !== "serve") {
    const command = runCommand(args, envConfig.DATABASE_PATH, readPassword);
    await Effect.runPromise(command.pipe(Effect.provide(storage)));
    return;
  }

  // The folder that holds the database also holds the secret and the setup key.
  const dataDir = dirname(envConfig.DATABASE_PATH);
  const secret = resolveSecret(envConfig.HOARD_SECRET, dataDir, envConfig.DATABASE_PATH);
  // Before the runtime: it would fail the jobs whose cookies this secret cannot read.
  await assertStoredCookiesReadable(
    secret,
    envConfig.HOARD_SECRET === undefined ? SECRET_FILE : "HOARD_SECRET",
    envConfig.DATABASE_PATH,
  );
  // The variable's path, else the image's, else (aria2 only) the PATH's; the Tools page says which.
  // aria2 is never updated from the Tools page, so its engine keeps the path found here.
  const aria2 = toolLocation(ARIA2, envConfig.TOOL_PINS.aria2, envConfig.TOOLS_IMAGE_DIR);
  // Versions are read here, for the Tools page, and again after each update from it.
  const tools = toolsLayer({
    toolsDir: envConfig.TOOLS_DIR,
    locate: locator(envConfig.TOOL_PINS, envConfig.TOOLS_IMAGE_DIR, envConfig.TOOLS_DIR),
  });
  const plugins = pluginsLayer({ folder: envConfig.PLUGINS_DIR });
  const jobs = Layer.unwrap(
    Effect.gen(function* () {
      const paths = yield* ToolPaths;
      const { claim } = yield* Plugins;
      return jobsLayer({
        downloadDir: envConfig.DOWNLOAD_DIR,
        secret,
        aria2cPath: aria2.path,
        // Asked at every spawn, so an update or the EJS choice on the Tools page needs no
        // restart. The cache is shared by all jobs, beside the database, so it outlives images.
        ytdlp: ytdlpFromToolPaths(paths, join(dataDir, "cache", "yt-dlp")),
        allowedHosts: envConfig.ALLOWED_HOSTS,
        claimPlugin: claim,
      });
    }),
  );
  const runtime = ManagedRuntime.make(
    jobs.pipe(Layer.provideMerge(Layer.mergeAll(tools, plugins)), Layer.provideMerge(storage)),
  );
  // Build the layers now, so a bad setting stops the start and queued jobs resume.
  await runtime.context();

  // Before listening, so no request can arrive while a stale key is still good.
  const setupKey = new SetupKey(dataDir);
  const adminExists = await runtime.runPromise(Admins.use((admins) => admins.configured));
  const announcement = settleSetupKey(setupKey, adminExists);
  if (announcement !== null) console.warn(announcement);

  const app = createApp(runtime, { setupKey }).listen({
    hostname: envConfig.SERVER_HOST,
    port: envConfig.SERVER_PORT,
    // Bun would otherwise read bodies up to 128 MB into memory.
    maxRequestBodySize: LIMITS.requestBytes,
    // Progress streams stay open while a download runs.
    idleTimeout: 0,
  });
  console.log(`Hoard listening on http://${app.server?.hostname}:${app.server?.port}`);

  // One line when a stop is asked for and one when it is done: a stop that hangs on a running
  // download is then visible in the log. Fixed text only, never a setting or a secret.
  const stop = async (): Promise<void> => {
    console.log("Hoard is stopping");
    try {
      await app.stop(true);
      await runtime.dispose();
    } catch {
      // Fixed text: what an error says can quote a setting or a secret.
      console.error("Hoard could not stop cleanly");
      process.exit(1);
    }
    console.log("Hoard has stopped");
    process.exit(0);
  };
  handleStopSignals(stop, () => {
    console.error("Hoard is stopping now, without waiting");
    process.exit(1);
  });
};

// No top-level await: the bytecode build does not support it.
main(Bun.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
