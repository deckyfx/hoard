/** What fills the list's place: grey rows, a failure, an empty state, or the table; and the status bar. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../../domain/ApiError.ts";

import type { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import type { Category } from "../../../domain/Category.ts";
import { type Job, LIMITS } from "../../../domain/Job.ts";
import { Notice } from "../../../ui/Notice.ts";
import type { DownloadsRoute } from "../../routes.ts";
import { formatClock, formatSpeed } from "../../shared/format.ts";
import { statusBar } from "../../shell/Panel.ts";
import type { H, Model } from "../components/model.ts";
import { formatLimit } from "../../settings/speedLimit.ts";
import { countRunning, isShown, shownInfo, type ViewInfo } from "../list.ts";
import { shownIn } from "../selection.ts";
import { sortJobs, sortOf } from "../sort.ts";
import { emptyState, jobTable, skeletonTable } from "./Table.ts";

/** What the list draws from. */
export interface ListFacts {
  /** The jobs, once listed. */
  readonly jobs: Option.Option<ReadonlyArray<Job>>;
  /** Why the first list failed, if it did. */
  readonly failure: Option.Option<string> | null;
  readonly all: ReadonlyArray<Job>;
  readonly inThisView: ReadonlyArray<Job>;
  readonly shown: ReadonlyArray<Job>;
  /** `null` until they have loaded. */
  readonly categories: ReadonlyArray<Category> | null;
  readonly info: ViewInfo;
  /** When the list shown was fetched; while the server is away, the last good one's. */
  readonly updatedAt: number | null;
  /** The server didn't answer the last poll. */
  readonly unreachable: boolean;
}

/** What the page draws from the jobs query, for its route and search. */
export const listFacts = (
  result: AsyncResult.AsyncResult<ReadonlyArray<Job>, ApiError>,
  route: DownloadsRoute,
  query: string,
  /** `null` until they have loaded. */
  categories: ReadonlyArray<Category> | null,
): ListFacts => {
  const { sort, dir } = sortOf(route.search);
  const jobs = AsyncResult.value(result);
  const all = Option.getOrElse(jobs, () => []);
  return {
    jobs,
    failure: AsyncResult.isFailure(result)
      ? Option.map(AsyncResult.error(result), ({ reason }) => reason)
      : null,
    all,
    inThisView: all.filter((job) => isShown(route.search, job)),
    shown: sortJobs(shownIn(all, route.search, query), sort, dir),
    categories,
    info: shownInfo(route.search, categories),
    updatedAt: AsyncResult.isSuccess(result)
      ? result.timestamp
      : AsyncResult.isFailure(result)
        ? Option.getOrNull(Option.map(result.previousSuccess, (success) => success.timestamp))
        : null,
    unreachable: Option.exists(AsyncResult.error(result), (error) => error.status === 0),
  };
};

/** The list's content for what is known so far. */
export const listContent = (
  h: H,
  facts: ListFacts,
  model: Model,
  route: DownloadsRoute,
  /** The API keys; none until they have loaded. */
  keys: Option.Option<ReadonlyArray<ApiKeyInfo>>,
  busy: (id: string) => boolean,
) =>
  Option.match(facts.jobs, {
    onNone: () =>
      facts.failure === null
        ? skeletonTable(h)
        : h.div
            .class("p-4")
            .children(
              Notice(h, "danger", { announce: true }).children(
                Option.getOrElse(facts.failure, () => "Can't list the downloads."),
              ),
            ),
    onSome: () =>
      facts.all.length === 0
        ? emptyState(
            h,
            "empty",
            "No downloads yet.",
            "Paste a link with Add URL, or right-click a link in Chrome and choose Download with Hoard.",
            "add",
          )
        : facts.inThisView.length === 0
          ? emptyState(
              h,
              facts.info.icon,
              facts.info.empty,
              "Choose All to see every download, or add one.",
              "add",
            )
          : facts.shown.length === 0
            ? emptyState(
                h,
                "noMatch",
                `No downloads match “${model.query.trim()}”.`,
                "Search looks in file names, hosts and who added them.",
                "clear",
              )
            : jobTable(h, facts, model, route, keys, busy),
  });

/**
 * The status bar: what runs, when the list was last fetched, the total speed
 * when its card is hidden, the speed limit when one is set, and the cap on what is listed.
 */
export const listStatus = (
  h: H,
  all: ReadonlyArray<Job>,
  updatedAt: number | null,
  /** The speed limit when one is set, and the total speed when no card shows it. */
  { limit, speed }: { readonly limit: number | null; readonly speed: number | null },
) => {
  const counts = countRunning(all);
  return statusBar(
    h,
    [
      h.span.children(
        `${counts.downloading} downloading · ${counts.queued} queued · ${counts.paused} paused`,
      ),
      updatedAt === null
        ? null
        : h.span
            .class("status-updated")
            .children(
              "Updated ",
              h.time
                .attr("datetime", new Date(updatedAt).toISOString())
                .children(formatClock(updatedAt)),
            ),
    ],
    [
      speed === null
        ? null
        : h.span.attr("data-total-speed", "").children(`Total: ${formatSpeed(speed)}`),
      limit === null
        ? null
        : h.span.attr("data-limit", "").children(`Limit: ${formatLimit(limit)}`),
      all.length >= LIMITS.listedJobs
        ? h.span
            .attr("data-capped", "")
            .children(`Showing the newest ${LIMITS.listedJobs} and every unfinished one.`)
        : null,
    ],
  );
};
