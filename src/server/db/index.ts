import { Effect, Layer } from "effect";

import { ApiKeys } from "../ports/ApiKeys.ts";
import { JobRepository } from "../ports/JobRepository.ts";

/**
 * SQLite storage for jobs and API keys. Stub until it is built.
 *
 * @param databasePath - SQLite file; created with its folder when missing.
 */
export const storageLayer = (databasePath: string): Layer.Layer<JobRepository | ApiKeys> =>
  Layer.merge(
    Layer.effect(JobRepository, Effect.die(`storage not implemented: ${databasePath}`)),
    Layer.effect(ApiKeys, Effect.die(`storage not implemented: ${databasePath}`)),
  );
