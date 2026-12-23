/**
 * The download speed limit as the dashboard shows and takes it: a number and a
 * unit (KiB/s or MiB/s), a few presets, and the server's bytes per second.
 * Pure, so the Speed limit page, the speed card's Limit menu and the status bar
 * share one set of words and rules.
 */
import { SPEED_LIMIT } from "../../domain/Settings.ts";

/** The units the limit is typed in. */
export const LIMIT_UNITS = ["KiB", "MiB"] as const;

/** One of {@link LIMIT_UNITS}. */
export type LimitUnit = (typeof LIMIT_UNITS)[number];

/** Bytes in one of each unit. */
const FACTOR: Readonly<Record<LimitUnit, number>> = { KiB: 1024, MiB: 1024 ** 2 };

/** The limits offered in one click, in bytes per second, slowest first. */
export const LIMIT_PRESETS: ReadonlyArray<number> = [
  64 * 1024,
  256 * 1024,
  1024 ** 2,
  5 * 1024 ** 2,
  10 * 1024 ** 2,
];

/** A number with at most two decimals, without trailing zeros: `1.5`, `64`. */
const trim = (value: number): string => String(Math.round(value * 100) / 100);

/** Whether two decimals of `unit` hold `bytes` exactly: a whole number of hundredths of it. */
const exact = (bytes: number, unit: LimitUnit): boolean => (bytes * 100) % FACTOR[unit] === 0;

/**
 * A limit split into what the form shows, without loss, so saving the form
 * unchanged stores the same bytes: the largest unit that is at most the limit
 * and holds it exactly in two decimals (1.5 MiB/s, 512 KiB/s). Else the
 * smallest unit, with every decimal it takes: 1500 bytes is 1.46484375 KiB/s.
 * A KiB is 2^10 bytes, so that is ten decimals at most.
 */
export const splitLimit = (
  bytes: number,
): { readonly amount: string; readonly unit: LimitUnit } => {
  const unit =
    LIMIT_UNITS.toReversed().find((each) => bytes >= FACTOR[each] && exact(bytes, each)) ??
    LIMIT_UNITS[0];
  return { amount: String(bytes / FACTOR[unit]), unit };
};

/** A limit in words, to two decimals at most: `Off`, `64 KiB/s`, `1.5 MiB/s`, `1.46 KiB/s`. */
export const formatLimit = (bytes: number | null): string => {
  if (bytes === null) return "Off";
  const unit: LimitUnit = bytes >= FACTOR.MiB ? "MiB" : "KiB";
  return `${trim(bytes / FACTOR[unit])} ${unit}/s`;
};

/** A typed limit, read: its bytes per second, or what is wrong with it in plain words. */
export type ParsedLimit =
  { readonly ok: true; readonly bytes: number } | { readonly ok: false; readonly error: string };

const NUMBER = /^\d+(?:[.,]\d+)?$/;

/**
 * Reads what was typed: a positive number (a comma may stand for the point),
 * in `unit`, rounded to whole bytes, within the server's bounds.
 */
export const parseLimit = (amount: string, unit: LimitUnit): ParsedLimit => {
  const text = amount.trim();
  if (text === "") return { ok: false, error: "Enter a speed, such as 1 MiB/s." };
  if (!NUMBER.test(text)) return { ok: false, error: "Enter a number, such as 1.5." };
  const bytes = Math.round(Number(text.replace(",", ".")) * FACTOR[unit]);
  if (bytes < SPEED_LIMIT.min) return { ok: false, error: "Use at least 1 KiB/s." };
  if (bytes > SPEED_LIMIT.max) return { ok: false, error: "Use at most 10240 MiB/s." };
  return { ok: true, bytes };
};

/** What is wrong with a typed limit, or `null` when it reads. */
export const limitError = (amount: string, unit: LimitUnit): string | null => {
  const parsed = parseLimit(amount, unit);
  return parsed.ok ? null : parsed.error;
};
