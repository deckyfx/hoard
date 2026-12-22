/**
 * Class lists of the dashboard. They match the extension's pages, which keep
 * their own copy: the two are separate bundles.
 */

export const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:focus-visible:outline-emerald-400";

export const INPUT = `w-full min-h-10 rounded-lg border border-slate-500 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-500 read-only:bg-slate-100 dark:border-slate-400 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400 dark:read-only:bg-slate-900 aria-invalid:border-red-600 aria-invalid:bg-red-50 dark:aria-invalid:border-red-400 dark:aria-invalid:bg-red-950/40 focus-visible:outline-2 focus-visible:outline-emerald-600 dark:focus-visible:outline-emerald-400`;

export const LABEL = "block text-sm font-medium";
export const HINT = "text-sm text-slate-600 dark:text-slate-400";
export const ERROR = "text-sm text-red-700 dark:text-red-400";

const CALLOUT = "rounded-lg border-l-4 p-3 text-sm";

export const WARNING = `${CALLOUT} border-amber-600 bg-amber-50 text-amber-950 dark:border-amber-400 dark:bg-amber-950/60 dark:text-amber-100`;
export const FAILURE = `${CALLOUT} border-red-600 bg-red-50 text-red-900 dark:border-red-400 dark:bg-red-950/60 dark:text-red-100`;
export const SUCCESS = `${CALLOUT} border-emerald-600 bg-emerald-50 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-100`;

/** A raised panel. */
export const CARD =
  "rounded-xl border border-slate-300 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900";

/** A native modal dialog; `dialog.app` in styles.css adds the backdrop and size. */
export const DIALOG = "app";

/** Text that only screen readers get. */
export const SR_ONLY = "sr-only";
