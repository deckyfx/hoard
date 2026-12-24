/** The download engines together: each job goes to the engine it names. */
import { Effect, Layer } from "effect";

import type { Engine } from "../../domain/Job.ts";
import type { HostGuard } from "../jobs/hostGuard.ts";
import { DownloadEngine } from "../ports/DownloadEngine.ts";
import { type Aria2Options, makeAria2Engine, scopedGuardProxy } from "./aria2.ts";
import { makeYtdlpEngine, type YtdlpOptions } from "./ytdlp.ts";

/** One {@link DownloadEngine} that passes every call to the engine of the request's job. */
export const routedEngine = (
  engines: Readonly<Record<Engine, DownloadEngine["Service"]>>,
): DownloadEngine["Service"] => ({
  download: (request) => engines[request.engine].download(request),
  completed: (request) => engines[request.engine].completed(request),
  publish: (request) => engines[request.engine].publish(request),
  discard: (request) => engines[request.engine].discard(request),
});

/**
 * {@link DownloadEngine} over aria2 for direct links and yt-dlp for streaming
 * sites, behind one guard proxy that checks every host either of them asks for.
 */
export const enginesLayer = (
  aria2: Aria2Options,
  ytdlp: YtdlpOptions,
): Layer.Layer<DownloadEngine, never, HostGuard> =>
  Layer.effect(
    DownloadEngine,
    Effect.gen(function* () {
      const proxy = yield* scopedGuardProxy;
      return routedEngine({
        aria2: yield* makeAria2Engine(aria2, proxy),
        ytdlp: makeYtdlpEngine(ytdlp, proxy),
      });
    }),
  );
