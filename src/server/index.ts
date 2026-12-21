import { Effect, Layer, ManagedRuntime } from "effect";

import { LIMITS } from "../domain/Job.ts";
import { envConfig } from "../env-config.ts";
import { createApp } from "./app.ts";
import { runCommand } from "./cli/index.ts";
import { readPassword } from "./cli/password.ts";
import { storageLayer } from "./db/index.ts";
import { jobsLayer } from "./jobs/index.ts";

/** `hoard` serves; `hoard key …` and `hoard admin …` manage access and exit. */
const main = async (args: ReadonlyArray<string>): Promise<void> => {
  const storage = storageLayer(envConfig.DATABASE_PATH);

  if (args.length > 0) {
    const command = runCommand(args, envConfig.DATABASE_PATH, readPassword);
    await Effect.runPromise(command.pipe(Effect.provide(storage)));
    return;
  }

  const runtime = ManagedRuntime.make(
    jobsLayer({
      downloadDir: envConfig.DOWNLOAD_DIR,
      secret: envConfig.HOARD_SECRET,
      aria2cPath: envConfig.ARIA2C_PATH,
      allowedHosts: envConfig.ALLOWED_HOSTS,
      concurrency: envConfig.MAX_CONCURRENT,
    }).pipe(Layer.provideMerge(storage)),
  );
  // Build the layers now, so a bad setting stops the start and queued jobs resume.
  await runtime.context();

  const app = createApp(runtime).listen({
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
