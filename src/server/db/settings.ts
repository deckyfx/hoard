import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect, Schema } from "effect";

import { DEFAULT_SETTINGS, ServerSettings } from "../../domain/Settings.ts";
import { EjsEngine } from "../../domain/Tools.ts";
import type { Settings } from "../ports/Settings.ts";
import { settings } from "./schema.ts";

/** The settings table's only row. */
const ROW_ID = 1;

/**
 * Checks what storage holds against the schema, so a value edited by hand
 * outside the bounds is a defect, not a limit aria2 is given.
 */
const decode = Schema.decodeUnknownSync(ServerSettings);

/** Checks the stored EJS runtime the same way. */
const decodeEngine = Schema.decodeUnknownSync(EjsEngine);

/**
 * {@link Settings} on SQLite: one row. The speed limit is written whole; the
 * EJS runtime, chosen on the Tools page, on its own.
 */
export const makeSettings = (db: BunSQLiteDatabase): Settings["Service"] => ({
  get: Effect.sync(() => {
    const row = db.select().from(settings).where(eq(settings.id, ROW_ID)).all()[0];
    return row ? decode({ downloadSpeedLimit: row.downloadSpeedLimit }) : DEFAULT_SETTINGS;
  }),

  set: (next) =>
    Effect.sync(() => {
      const values = { downloadSpeedLimit: decode(next).downloadSpeedLimit };
      const [row] = db
        .insert(settings)
        .values({ id: ROW_ID, ...values })
        .onConflictDoUpdate({ target: settings.id, set: values })
        .returning()
        .all();
      return decode({ downloadSpeedLimit: row?.downloadSpeedLimit ?? null });
    }),

  ejsEngine: Effect.sync(() => {
    const row = db.select().from(settings).where(eq(settings.id, ROW_ID)).all()[0];
    return row ? decodeEngine(row.ejsEngine) : "quickjs";
  }),

  setEjsEngine: (engine) =>
    Effect.sync(() => {
      const values = { ejsEngine: decodeEngine(engine) };
      const [row] = db
        .insert(settings)
        .values({ id: ROW_ID, ...values })
        .onConflictDoUpdate({ target: settings.id, set: values })
        .returning()
        .all();
      return decodeEngine(row?.ejsEngine ?? engine);
    }),
});
