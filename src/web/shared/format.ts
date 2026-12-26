/** Numbers and times as the dashboard shows them. */

/** Binary units, smallest first. */
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/** A size such as `1.5 MiB`. */
export const formatBytes = (bytes: number): string => {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${UNITS[unit]}`;
};

/** A transfer rate such as `1.5 MiB/s`. */
export const formatSpeed = (bytesPerSecond: number): string => `${formatBytes(bytesPerSecond)}/s`;

/**
 * A span of whole seconds in the two largest units, such as `2h 5m` or `4m 3s`,
 * worded by `Intl.DurationFormat`.
 *
 * @param locale - `undefined` for the reader's own.
 */
export const formatDuration = (totalSeconds: number, locale?: string): string => {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const parts =
    hours > 0 ? { hours, minutes } : minutes > 0 ? { minutes, seconds: rest } : { seconds: rest };
  return new Intl.DurationFormat(locale, { style: "narrow" }).format(parts);
};

/**
 * Time left, or `null` when it can't be told: unknown size, no transfer, or
 * nothing left.
 */
export const formatEta = (
  sizeBytes: number | null,
  doneBytes: number,
  bytesPerSecond: number,
  locale?: string,
): string | null => {
  if (sizeBytes === null || bytesPerSecond <= 0 || doneBytes >= sizeBytes) return null;
  return formatDuration((sizeBytes - doneBytes) / bytesPerSecond, locale);
};

/** Steps of {@link formatRelative}: below `limit` seconds, count in `unit` of `seconds`. */
const STEPS: ReadonlyArray<{
  readonly limit: number;
  readonly unit: Intl.RelativeTimeFormatUnit;
  readonly seconds: number;
}> = [
  { limit: 45 * 60, unit: "minute", seconds: 60 },
  { limit: 22 * 3600, unit: "hour", seconds: 3600 },
  { limit: 26 * 86400, unit: "day", seconds: 86400 },
  { limit: 320 * 86400, unit: "month", seconds: 30 * 86400 },
  { limit: Number.POSITIVE_INFINITY, unit: "year", seconds: 365 * 86400 },
];

/**
 * How long ago `iso` was, seen from `nowMs`, such as `3 minutes ago` or
 * `yesterday`. Under 45 seconds, and for a clock that runs a little behind
 * the server's, it is `just now`.
 *
 * @param locale - `undefined` for the reader's own.
 */
export const formatRelative = (iso: string, nowMs: number, locale?: string): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const elapsed = (nowMs - then) / 1000;
  if (elapsed < 45) return "just now";
  const step = STEPS.find(({ limit }) => elapsed < limit) ?? STEPS[STEPS.length - 1]!;
  const count = Math.max(1, Math.round(elapsed / step.seconds));
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-count, step.unit);
};

/**
 * A date and time such as `Dec 21, 2026, 3:04 PM`, for a tooltip beside a
 * relative time.
 *
 * @param locale - `undefined` for the reader's own.
 */
export const formatDateTime = (iso: string, locale?: string): string => {
  const at = Date.parse(iso);
  return Number.isNaN(at)
    ? iso
    : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at);
};

/**
 * When something was added, short enough for a table column: `just now`,
 * `5 min. ago` or `3 hr. ago` within the day, then the date, as `Dec 19`, with
 * the year once it is another year's.
 *
 * @param locale - `undefined` for the reader's own.
 */
export const formatAdded = (iso: string, nowMs: number, locale?: string): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const elapsed = (nowMs - then) / 1000;
  if (elapsed < 45) return "just now";
  const short = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  if (elapsed < 45 * 60) return short.format(-Math.max(1, Math.round(elapsed / 60)), "minute");
  if (elapsed < 22 * 3600) return short.format(-Math.round(elapsed / 3600), "hour");
  const sameYear = new Date(then).getFullYear() === new Date(nowMs).getFullYear();
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(then);
};

/**
 * A time of day with seconds, such as `3:04:05 PM`, for when a list was
 * last refreshed.
 *
 * @param locale - `undefined` for the reader's own.
 */
export const formatClock = (epochMs: number, locale?: string): string =>
  new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(epochMs);

/**
 * When a log entry was written, such as `Dec 26, 3:04:05 PM`.
 *
 * @param locale - `undefined` for the reader's own.
 */
export const formatLogTime = (iso: string, locale?: string): string => {
  const at = Date.parse(iso);
  return Number.isNaN(at)
    ? iso
    : new Intl.DateTimeFormat(locale, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      }).format(at);
};

/** A rate split into its number and unit, such as `["1.5", "MiB/s"]`, to set the unit smaller. */
export const speedParts = (bytesPerSecond: number): readonly [number: string, unit: string] => {
  const [value = "0", unit = "B"] = formatBytes(bytesPerSecond).split(" ");
  return [value, `${unit}/s`];
};
