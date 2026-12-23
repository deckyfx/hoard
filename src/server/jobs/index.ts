import { Layer } from "effect";

import { aria2EngineLayer } from "../engines/aria2.ts";
import type { JobRepository } from "../ports/JobRepository.ts";
import type { Jobs } from "../ports/Jobs.ts";
import type { Settings } from "../ports/Settings.ts";
import { hostGuardLayer, type Lookup } from "./hostGuard.ts";
import { jobCoreLayer } from "./service.ts";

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

/** What tests replace. */
export interface JobsOverrides {
  readonly lookup?: Lookup;
  readonly retryWaitSeconds?: number;
}

/** {@link jobsLayer} with its name resolution and retry timing replaceable. */
export const jobsLayerWith = (
  config: JobsConfig,
  overrides: JobsOverrides,
): Layer.Layer<Jobs, never, JobRepository | Settings> =>
  jobCoreLayer(config).pipe(
    Layer.provide(
      aria2EngineLayer({
        aria2cPath: config.aria2cPath,
        ...(overrides.retryWaitSeconds === undefined
          ? {}
          : { retryWaitSeconds: overrides.retryWaitSeconds }),
      }),
    ),
    Layer.provide(hostGuardLayer(config.allowedHosts, overrides.lookup)),
  );

/** The job core over the aria2 engine. */
export const jobsLayer = (config: JobsConfig): Layer.Layer<Jobs, never, JobRepository | Settings> =>
  jobsLayerWith(config, {});
