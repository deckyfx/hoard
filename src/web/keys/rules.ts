/** The rules of API keys on the keys page: the name form, the table's order, and what a revoke leaves running. */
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
 * Jobs added by a key that have not finished, so revoking it warns that they
 * keep running. Matched by id: a reused name is another key.
 */
export const unfinishedBy = (key: ApiKeyInfo, jobs: ReadonlyArray<Job>): number =>
  jobs.filter((job) => job.createdByKeyId === key.id && !isFinished(job.state)).length;

/** Active keys first, newest first; revoked keys after them. */
export const sortKeys = (keys: ReadonlyArray<ApiKeyInfo>): ReadonlyArray<ApiKeyInfo> =>
  [...keys].sort(
    (a, b) =>
      Number(a.revokedAt !== null) - Number(b.revokedAt !== null) ||
      b.createdAt.localeCompare(a.createdAt),
  );

/** The active key named `name`, the one a revoke asks about, if it is listed. */
export const activeKey = (
  keys: ReadonlyArray<ApiKeyInfo>,
  name: string | null,
): ApiKeyInfo | null =>
  name === null ? null : (keys.find((key) => key.name === name && key.revokedAt === null) ?? null);
