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
     * Fails with `UrlRefused` for an address Hoard will not fetch, and with
     * `LookupBusy` when as many lookups as allowed are running already.
     */
    resolve(
      request: ResolveRequest,
    ): Effect.Effect<Resolved, LookupFailed | LookupBusy | UrlRefused>;
    /**
     * {@link resolve} for a person choosing what to download: a file is also
     * probed for its size, type, host and whether it resumes, and an address
     * yt-dlp knows nothing about (or a yt-dlp that cannot start) is answered
     * as a file, as an `auto` job takes it, rather than refused.
     */
    inspect(
      request: ResolveRequest,
    ): Effect.Effect<Resolved, LookupFailed | LookupBusy | UrlRefused>;
  }
>()("hoard/PageLookup") {}
