/** The window's titles: what Chrome shows on the window, so one left behind still reads right. */
import type { JobState } from "../../domain/Job.ts";
import type { Watched } from "./services/watchJob.ts";

/** The confirm step's title. */
export const CONFIRM_TITLE = "Download with Hoard";

/** While a download runs, or waits its turn. */
export const RUNNING_TITLE = "Hoard is Downloading…";

/** The title of each state of a job. */
const BY_STATE: Readonly<Record<JobState, string>> = {
  queued: RUNNING_TITLE,
  resolving: RUNNING_TITLE,
  downloading: RUNNING_TITLE,
  "post-processing": RUNNING_TITLE,
  paused: "Hoard: Paused",
  done: "Hoard: Downloaded",
  failed: "Hoard: Download failed",
};

/**
 * The progress step's title.
 *
 * @param watched - What the window knows, or `null` before it knows anything.
 * @param lost - Following the job failed for good.
 */
export const progressTitle = (watched: Watched | null, lost = false): string => {
  if (lost) return "Hoard: Lost track of the download";
  if (watched === null) return RUNNING_TITLE;
  return watched._tag === "Removed" ? "Hoard: Removed" : BY_STATE[watched.job.state];
};
