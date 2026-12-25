import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect, Schema } from "effect";

import {
  captureProblem,
  CaptureRules,
  CaptureRulesRefused,
  tidyCaptureRules,
} from "../../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { DEFAULT_SETTINGS, ServerSettings, SettingsChange } from "../../domain/Settings.ts";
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

/** Checks a change before it is stored. Fields it does not name are absent, not `undefined`. */
const decodeChange = Schema.decodeUnknownSync(SettingsChange);

/** The settings a row holds. */
const settingsOf = (row: typeof settings.$inferSelect | undefined): ServerSettings =>
  row
    ? decode({
        downloadSpeedLimit: row.downloadSpeedLimit,
        simultaneousDownloads: row.simultaneousDownloads,
        sortIntoFolders: row.sortIntoFolders,
      })
    : DEFAULT_SETTINGS;

/** Checks the stored EJS runtime the same way. */
const decodeEngine = Schema.decodeUnknownSync(EjsEngine);

/** Checks the stored capture rules the same way. */
const decodeRules = Schema.decodeUnknownSync(CaptureRules);

/**
 * {@link Settings} on SQLite: one row, each setting written on its own; the
 * EJS runtime is chosen on the Tools page.
 */
export const makeSettings = (db: BunSQLiteDatabase): Settings["Service"] => ({
  get: Effect.sync(() => {
    return settingsOf(db.select().from(settings).where(eq(settings.id, ROW_ID)).all()[0]);
  }),

  set: (change) =>
    Effect.sync(() => {
      const values = decodeChange(change);
      // Drizzle rejects an update that sets nothing.
      if (Object.keys(values).length === 0) {
        return settingsOf(db.select().from(settings).where(eq(settings.id, ROW_ID)).all()[0]);
      }
      const [row] = db
        .insert(settings)
        .values({ id: ROW_ID, ...values })
        .onConflictDoUpdate({ target: settings.id, set: values })
        .returning()
        .all();
      return settingsOf(row);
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

  captureRules: Effect.sync(() => {
    const row = db.select().from(settings).where(eq(settings.id, ROW_ID)).all()[0];
    return row?.captureRules ? decodeRules(row.captureRules) : DEFAULT_CAPTURE_RULES;
  }),

  setCaptureRules: (rules) =>
    Effect.suspend(() => {
      const captureRules = tidyCaptureRules(rules);
      const problem = captureProblem(captureRules);
      if (problem !== null) {
        return Effect.fail(new CaptureRulesRefused({ reason: problem.reason }));
      }
      db.insert(settings)
        .values({ id: ROW_ID, captureRules })
        .onConflictDoUpdate({ target: settings.id, set: { captureRules } })
        .run();
      return Effect.succeed(captureRules);
    }),
});
