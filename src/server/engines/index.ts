/** The download engines together: each job goes to the engine it names. */
import { Context, Effect, Layer, Stream } from "effect";

import type { Engine } from "../../domain/Job.ts";
import { HostGuard } from "../jobs/hostGuard.ts";
import {
  DownloadEngine,
  EngineError,
  type EngineRequest,
  ResumableFailure,
} from "../ports/DownloadEngine.ts";
import { PageLookup } from "../ports/PageLookup.ts";
import type { ClaimPlugin } from "../ports/Plugins.ts";
import { type Aria2Options, makeAria2Engine, scopedGuardProxy } from "./aria2.ts";
import { makePageLookup } from "./lookup.ts";
import { hasStaged, stageOnly, stagingDirectory } from "./partialFiles.ts";
import { makeSites, type Sites } from "./sites.ts";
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
 * `engine`, but for an address a plugin is for, each download first asks the
 * plugin where the media is now. Only the download differs: the job, its
 * folder and what follows stay those of the address the person gave.
 */
export const withSites = (
  engine: DownloadEngine["Service"],
  sites: Sites,
  guard: HostGuard["Service"],
): DownloadEngine["Service"] => {
  /** Keeps what an earlier attempt fetched: the site may only be down for now. */
  const failure = (request: EngineRequest, reason: string) =>
    hasStaged(stagingDirectory(request.directory, request.jobId))
      ? new ResumableFailure({ reason })
      : new EngineError({ reason });
  return {
    ...engine,
    download: (request, note) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const media = yield* sites
            .find(request)
            .pipe(Effect.mapError(({ reason }) => failure(request, reason)));
          /** Starts over when what an earlier attempt left is of another media. */
          const stage = (identity: string | null) =>
            Effect.try({
              try: () => {
                if (stageOnly(stagingDirectory(request.directory, request.jobId), identity)) {
                  note("warning", "This is another file than before, so it starts over");
                }
              },
              catch: () => failure(request, "Could not prepare the download folder"),
            });
          if (media === null) {
            yield* stage(null);
            return engine.download(request, note);
          }
          // aria2 would save the playlist's text and call it done.
          if (request.engine === "aria2" && media.kind !== "file") {
            return yield* failure(
              request,
              `${media.plugin} found a video stream, but this download was added as a file. Remove it and add it again.`,
            );
          }
          note("info", `${media.plugin} found the media`);
          // Before what is here can be deleted for it: an address that is refused costs nothing.
          if (hasStaged(stagingDirectory(request.directory, request.jobId))) {
            const verdict = yield* Effect.promise(() => guard.check(new URL(media.url).hostname));
            if (verdict.status !== "allowed") return yield* failure(request, verdict.reason);
          }
          yield* stage(media.identity);
          const begun = hasStaged(stagingDirectory(request.directory, request.jobId));
          const download = engine.download(
            {
              ...request,
              url: media.url,
              referer: media.referer,
              userAgent: media.userAgent,
              headers: media.headers,
              fileName: request.fileName ?? media.fileName,
            },
            note,
          );
          // The plugin may find it elsewhere next time, so a refusal costs nothing that is here.
          return begun
            ? download.pipe(Stream.mapError(({ reason }) => new ResumableFailure({ reason })))
            : download;
        }),
      ),
  };
};

/**
 * {@link DownloadEngine} over aria2 for direct links and yt-dlp for streaming
 * sites, and the {@link PageLookup} that tells them apart, behind one guard
 * proxy that checks every host any of them asks for.
 */
export const enginesLayer = (
  aria2: Aria2Options,
  ytdlp: YtdlpSource,
  claim: ClaimPlugin = () => null,
): Layer.Layer<DownloadEngine | PageLookup, never, HostGuard> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const proxy = yield* scopedGuardProxy;
      const guard = yield* HostGuard;
      const sites = makeSites(claim, proxy);
      const engines = routedEngine({
        aria2: yield* makeAria2Engine(aria2, proxy),
        ytdlp: makeYtdlpEngine(ytdlp, proxy),
      });
      return Context.make(DownloadEngine, withSites(engines, sites, guard)).pipe(
        Context.add(PageLookup, makePageLookup(ytdlp, proxy, guard, { sites })),
      );
    }),
  );
