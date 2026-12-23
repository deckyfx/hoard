/** The rules of API keys on the keys page: the name form, the table's order, and what a delete leaves running. */
import { Validation } from "effect/ui";

import type { ApiKeyInfo } from "../../domain/ApiKey.ts";
import { isFinished, type Job } from "../../domain/Job.ts";

/** The server's rule for key names, checked here first so mistakes show at once. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Rules of the new key form. */
export const KeyValidation = Validation.make(
  {
    name: {
      required: "Enter a name, such as laptop",
      rules: [
        [(name) => name.trim().length <= 64, "At most 64 characters"],
        [
          (name) => NAME.test(name.trim()),
          "Use letters, digits, dots, dashes or underscores, starting with a letter or digit",
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/**
 * Jobs added by a key that have not finished, so deleting it warns that they
 * keep running. Matched by id: a reused name is another key.
 */
export const unfinishedBy = (key: ApiKeyInfo, jobs: ReadonlyArray<Job>): number =>
  jobs.filter((job) => job.createdByKeyId === key.id && !isFinished(job.state)).length;

/** Newest first; the same time keeps the later id first. */
export const sortKeys = (keys: ReadonlyArray<ApiKeyInfo>): ReadonlyArray<ApiKeyInfo> =>
  [...keys].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);

/** The key named `name`, the one a delete asks about, if it is listed. */
export const findKey = (keys: ReadonlyArray<ApiKeyInfo>, name: string | null): ApiKeyInfo | null =>
  name === null ? null : (keys.find((key) => key.name === name) ?? null);
