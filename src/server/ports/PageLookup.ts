import { Context, type Effect } from "effect";

import type { UrlRefused } from "../../domain/Job.ts";
import type { LookupBusy, LookupFailed, Resolved, ResolveRequest } from "../../domain/Resolve.ts";

/**
 * Looks an address up before it is downloaded: what it is, and what can be
 * taken from it. Used by `POST /api/jobs/resolve` and to settle `auto` jobs.
 */
export class PageLookup extends Context.Service<
  PageLookup,
  {
    /**
     * Whether a plugin finds the media at this address. Only a lookup then
     * tells what it is, so a job for it is never taken for a plain file.
     */
    claims(url: string): boolean;
    /**
     * For a job, which holds a download slot already, so these are bounded by
     * those and never refused as busy. Fails with `UrlRefused` for an address
     * Hoard will not fetch. A lookup that runs out of time answers with the
     * file, when the address turns out to be one.
     */
    resolve(request: ResolveRequest): Effect.Effect<Resolved, LookupFailed | UrlRefused>;
    /**
     * {@link resolve} for a person choosing what to download, at most as many at
     * once as `LOOKUP_LIMITS` says (`LookupBusy` beyond): a file is also
     * probed for its size, type, host and whether it resumes, and an address
     * yt-dlp knows nothing about (or a yt-dlp that cannot start) is answered
     * as a file, as an `auto` job takes it, rather than refused.
     */
    inspect(
      request: ResolveRequest,
    ): Effect.Effect<Resolved, LookupFailed | LookupBusy | UrlRefused>;
  }
>()("hoard/PageLookup") {}
