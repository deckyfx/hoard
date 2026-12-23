import type { Job } from "../../../domain/Job.ts";

/** A name for a job the engine hasn't named yet: the last part of its address, or the address. */
export const jobName = (job: Pick<Job, "fileName" | "url">): string =>
  job.fileName ?? URL.parse(job.url)?.pathname.split("/").filter(Boolean).pop() ?? job.url;
