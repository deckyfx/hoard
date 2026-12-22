import { DateTime, Effect, Schema } from "effect";

/** How often one kind of failure is reported at most, so a database that stays busy does not flood the log. */
const REPORT_EVERY_MS = 60_000;

/** A write that may fail without harm. `kind` is the error's class and code only: what it quotes may hold a secret. */
class WriteFailed extends Schema.TaggedError<WriteFailed>()("WriteFailed", {
  kind: Schema.String,
}) {}

/** The class and code of a storage error, such as `Error SQLITE_BUSY`. */
const kindOf = (error: unknown): string =>
  error instanceof Error
    ? "code" in error && typeof error.code === "string"
      ? `${error.name} ${error.code}`
      : error.name
    : "not an Error";

/** When each failure was last reported, by what was being written and the kind of error. */
const reported = new Map<string, number>();

/**
 * Runs a write that only serves display or renewal, such as when a key was last used or a
 * session's longer lifetime. The caller is already authenticated by what was read, so a
 * failed write (a busy or full database) must not fail the request: it is skipped, and
 * reported at most once a minute per kind of error, by kind only.
 *
 * @param what - What the write is for, in words that follow "Could not": "record the use of an API key".
 * @param write - The synchronous write.
 * @returns Whether the write happened.
 */
export const bestEffort = (what: string, write: () => void): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const failure = yield* Effect.try({
      try: write,
      catch: (error) => new WriteFailed({ kind: kindOf(error) }),
    }).pipe(Effect.flip, Effect.option);
    if (failure._tag === "None") return true;
    const at = DateTime.toEpochMillis(yield* DateTime.now);
    const id = `${what}|${failure.value.kind}`;
    if (at - (reported.get(id) ?? Number.NEGATIVE_INFINITY) >= REPORT_EVERY_MS) {
      reported.set(id, at);
      console.error(`Could not ${what} (${failure.value.kind}); carrying on without it`);
    }
    return false;
  });
