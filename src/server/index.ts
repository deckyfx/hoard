import { dirname } from "node:path";

import { Effect, Layer, ManagedRuntime } from "effect";

import { LIMITS } from "../domain/Job.ts";
import { envConfig } from "../env-config.ts";
import { createApp } from "./app.ts";
import { assertStoredCookiesReadable, resolveSecret, SECRET_FILE } from "./auth/secret-file.ts";
import { SetupKey, settleSetupKey } from "./auth/setup-key.ts";
import { runCommand } from "./cli/index.ts";
import { readPassword } from "./cli/password.ts";
import { storageLayer } from "./db/index.ts";
import { jobsLayer } from "./jobs/index.ts";
import { Admins } from "./ports/Admins.ts";

/**
 * `hoard` serves; `hoard key …` and `hoard admin …` manage access and exit.
 * Only serving needs the secret, so the commands never read or make it.
 */
const main = async (args: ReadonlyArray<string>): Promise<void> => {
  const storage = storageLayer(envConfig.DATABASE_PATH);

  if (args.length > 0) {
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
  const runtime = ManagedRuntime.make(
    jobsLayer({
      downloadDir: envConfig.DOWNLOAD_DIR,
      secret,
      aria2cPath: envConfig.ARIA2C_PATH,
      allowedHosts: envConfig.ALLOWED_HOSTS,
      concurrency: envConfig.MAX_CONCURRENT,
    }).pipe(Layer.provideMerge(storage)),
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

  const stop = async (): Promise<void> => {
    await app.stop(true);
    await runtime.dispose();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
};

// No top-level await: the bytecode build does not support it.
main(Bun.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
