/** The download engines together: each job goes to the engine it names. */
import { Context, Effect, Layer } from "effect";

import type { Engine } from "../../domain/Job.ts";
import { HostGuard } from "../jobs/hostGuard.ts";
import { DownloadEngine } from "../ports/DownloadEngine.ts";
import { PageLookup } from "../ports/PageLookup.ts";
import { type Aria2Options, makeAria2Engine, scopedGuardProxy } from "./aria2.ts";
import { makePageLookup } from "./lookup.ts";
import { makeYtdlpEngine, type YtdlpSource } from "./ytdlp.ts";

/** One {@link DownloadEngine} that passes every call to the engine of the request's job. */
export const routedEngine = (
  engines: Readonly<Record<Engine, DownloadEngine["Service"]>>,
): DownloadEngine["Service"] => ({
  download: (request, note) => engines[request.engine].download(request, note),
  completed: (request) => engines[request.engine].completed(request),
  publish: (request, folderFor) => engines[request.engine].publish(request, folderFor),
  discard: (request) => engines[request.engine].discard(request),
});

/**
 * {@link DownloadEngine} over aria2 for direct links and yt-dlp for streaming
 * sites, and the {@link PageLookup} that tells them apart, behind one guard
 * proxy that checks every host any of them asks for.
 */
export const enginesLayer = (
  aria2: Aria2Options,
  ytdlp: YtdlpSource,
): Layer.Layer<DownloadEngine | PageLookup, never, HostGuard> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const proxy = yield* scopedGuardProxy;
      const guard = yield* HostGuard;
      const engine = routedEngine({
        aria2: yield* makeAria2Engine(aria2, proxy),
        ytdlp: makeYtdlpEngine(ytdlp, proxy),
      });
      return Context.make(DownloadEngine, engine).pipe(
        Context.add(PageLookup, makePageLookup(ytdlp, proxy, guard)),
      );
    }),
  );
