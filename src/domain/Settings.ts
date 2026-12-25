import { Schema } from "effect";

/** Bounds of the download speed limit, in bytes per second. */
export const SPEED_LIMIT = {
  /** 1 KiB/s: anything slower is no use, and aria2 would time out. */
  min: 1024,
  /** 10 GiB/s: faster than any link Hoard runs on, so a larger number is a typo. */
  max: 10 * 1024 ** 3,
} as const;

/** How many downloads may run at once. */
export const SIMULTANEOUS = { min: 1, max: 9 } as const;

/**
 * The server's settings, changed by an admin in the dashboard and kept in the
 * database. Not environment variables: they change while the server runs.
 */
export const ServerSettings = Schema.Struct({
  /**
   * Bytes per second each download may use, `null` for no limit. It applies to
   * every download on its own, not to all of them together: aria2 runs one
   * process per download and takes the limit on its command line. A change
   * reaches a download when it starts or resumes; `POST /api/settings/apply`
   * restarts the running ones so they take it at once.
   */
  downloadSpeedLimit: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: SPEED_LIMIT.min, maximum: SPEED_LIMIT.max })),
  ),
  /**
   * How many downloads run at once; the others wait in the queue. Lowering it
   * stops nothing: no other starts until fewer than this run.
   */
  simultaneousDownloads: Schema.Int.check(
    Schema.isBetween({ minimum: SIMULTANEOUS.min, maximum: SIMULTANEOUS.max }),
  ),
  /**
   * Whether a finished file goes to its category's folder inside the download
   * folder. Read as each download finishes: files already there stay.
   */
  sortIntoFolders: Schema.Boolean,
});

/** Decoded form of {@link ServerSettings}. */
export type ServerSettings = typeof ServerSettings.Type;

/** What a new server starts with. */
export const DEFAULT_SETTINGS: ServerSettings = {
  downloadSpeedLimit: null,
  simultaneousDownloads: 3,
  sortIntoFolders: true,
};

/** Some of the settings, to store; the others stay as they are. */
export const SettingsChange = Schema.Struct({
  downloadSpeedLimit: Schema.optionalKey(ServerSettings.fields.downloadSpeedLimit),
  simultaneousDownloads: Schema.optionalKey(ServerSettings.fields.simultaneousDownloads),
  sortIntoFolders: Schema.optionalKey(ServerSettings.fields.sortIntoFolders),
});

/** Decoded form of {@link SettingsChange}. */
export type SettingsChange = typeof SettingsChange.Type;

/** The answer of `POST /api/settings/apply`. */
export const AppliedSettings = Schema.Struct({
  /**
   * How many running downloads were stopped and rescheduled. Counted once each
   * new run is forked, before aria2 relaunches. Each one takes the limit stored
   * at the moment it starts; if the settings cannot be read then, the last value
   * read is used (logged). A download whose server cannot resume starts over
   * from the first byte.
   */
  restarted: Schema.Finite,
});

/** Decoded form of {@link AppliedSettings}. */
export type AppliedSettings = typeof AppliedSettings.Type;
