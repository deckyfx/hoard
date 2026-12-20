import { drizzle } from "drizzle-orm/bun-sqlite";
import { Context, Effect, Layer } from "effect";

import { ApiKeys } from "../ports/ApiKeys.ts";
import { JobRepository } from "../ports/JobRepository.ts";
import { makeApiKeys } from "./api-keys.ts";
import { closeDatabase, openDatabase } from "./database.ts";
import { makeJobRepository } from "./job-repository.ts";

/**
 * SQLite storage for jobs and API keys, on one connection that closes with the
 * Layer. A database that cannot be opened or migrated is a defect.
 *
 * @param databasePath - SQLite file; created with its folder when missing.
 */
export const storageLayer = (databasePath: string): Layer.Layer<JobRepository | ApiKeys> =>
  Layer.effectContext(
    Effect.acquireRelease(
      Effect.sync(() => openDatabase(databasePath)),
      (sqlite) => Effect.sync(() => closeDatabase(sqlite)),
    ).pipe(
      Effect.map((sqlite) => {
        const db = drizzle(sqlite);
        return Context.make(JobRepository, makeJobRepository(db)).pipe(
          Context.add(ApiKeys, makeApiKeys(db)),
        );
      }),
    ),
  );
