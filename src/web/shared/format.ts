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
