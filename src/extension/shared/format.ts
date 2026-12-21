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
 * Time left such as `2 h 5 min`, or `null` when it can't be told: unknown
 * size or no transfer.
 */
export const formatEta = (
  sizeBytes: number | null,
  doneBytes: number,
  bytesPerSecond: number,
): string | null => {
  if (sizeBytes === null || bytesPerSecond <= 0 || doneBytes >= sizeBytes) return null;
  const seconds = Math.ceil((sizeBytes - doneBytes) / bytesPerSecond);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
