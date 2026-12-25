import type { Database } from "bun:sqlite";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { Context, Effect, Layer } from "effect";

import { Admins } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import { Categories } from "../ports/Categories.ts";
import { JobRepository } from "../ports/JobRepository.ts";
import { Settings } from "../ports/Settings.ts";
import { makeAdmins } from "./admins.ts";
import { makeApiKeys } from "./api-keys.ts";
import { makeCategories } from "./categories.ts";
import { closeDatabase, openDatabase } from "./database.ts";
import { makeJobRepository } from "./job-repository.ts";
import { makeSettings } from "./settings.ts";

/** Everything the database stores. */
export type Storage = JobRepository | ApiKeys | Admins | Settings | Categories;

/**
 * The stores over an open, migrated database. The caller closes it.
 *
 * @param sqlite - Open database, migrated to this build's schema.
 */
export const storageContext = (sqlite: Database): Context.Context<Storage> => {
  const db = drizzle(sqlite);
  return Context.make(JobRepository, makeJobRepository(db)).pipe(
    Context.add(ApiKeys, makeApiKeys(db)),
    Context.add(Admins, makeAdmins(db)),
    Context.add(Settings, makeSettings(db)),
    Context.add(Categories, makeCategories(db)),
  );
};

/**
 * SQLite storage for jobs, API keys, admins, settings and categories, on one connection that closes
 * with the Layer. A database that cannot be opened or migrated is a defect.
 *
 * @param databasePath - SQLite file; created with its folder when missing.
 */
export const storageLayer = (databasePath: string): Layer.Layer<Storage> =>
  Layer.effectContext(
    Effect.acquireRelease(
      Effect.sync(() => openDatabase(databasePath)),
      (sqlite) => Effect.sync(() => closeDatabase(sqlite)),
    ).pipe(Effect.map(storageContext)),
  );
