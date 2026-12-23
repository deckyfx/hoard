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

/** A limit split into what the form shows: MiB from 1 MiB/s up, KiB below. */
export const splitLimit = (bytes: number): { readonly amount: string; readonly unit: LimitUnit } =>
  bytes >= FACTOR.MiB
    ? { amount: trim(bytes / FACTOR.MiB), unit: "MiB" }
    : { amount: trim(bytes / FACTOR.KiB), unit: "KiB" };

/** A limit in words: `Off`, `64 KiB/s`, `1.5 MiB/s`. */
export const formatLimit = (bytes: number | null): string => {
  if (bytes === null) return "Off";
  const { amount, unit } = splitLimit(bytes);
  return `${amount} ${unit}/s`;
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
