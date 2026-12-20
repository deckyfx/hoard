import { Effect, Layer } from "effect";

import type { JobRepository } from "../ports/JobRepository.ts";
import { Jobs } from "../ports/Jobs.ts";

/** Settings of the job core. */
export interface JobsConfig {
  /** Absolute folder all downloads stay inside. */
  readonly downloadDir: string;
  /** Secret that encrypts cookies at rest. */
  readonly secret: string;
  readonly aria2cPath: string;
  /** Hosts allowed although they resolve to private addresses. */
  readonly allowedHosts: ReadonlyArray<string>;
  readonly concurrency: number;
}

/** The job core over the aria2 engine. Stub until it is built. */
export const jobsLayer = (config: JobsConfig): Layer.Layer<Jobs, never, JobRepository> =>
  Layer.effect(Jobs, Effect.die(`jobs not implemented: ${config.downloadDir}`));
