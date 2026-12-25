/** What both the dashboard and the extension say about a looked-up page or file. */

/** Whether an address is YouTube Music's, where people come for the sound. */
export const isMusicSite = (url: string): boolean =>
  URL.parse(url)?.hostname === "music.youtube.com";

/** A length as a clock reads it: `m:ss`, or `h:mm:ss` for an hour or more. */
export const clockDuration = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
};

/** Decimal units, as sites and file managers state sizes. */
const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** A size such as `1.8 GB`, in decimal units. */
export const shortSize = (bytes: number): string => {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
};

/** An estimated size, marked as one: `~1.8 GB`. */
export const estimatedSize = (bytes: number): string => `~${shortSize(bytes)}`;
