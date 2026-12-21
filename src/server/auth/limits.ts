/** Limits on password checks. In memory only: a restart clears them. */
export const LOGIN_LIMITS = {
  /** Failures in a row that cost nothing; after them each attempt waits. */
  freeFailures: 5,
  /** The longest wait, in seconds. */
  maxWaitSeconds: 15 * 60,
  /** Password checks running at once; argon2id uses tens of MB each. */
  concurrentChecks: 2,
  /** Usernames whose failures are remembered; the oldest is forgotten first. */
  trackedNames: 10_000,
} as const;

/** Failures in a row, and when the last one happened. */
interface Streak {
  readonly failures: number;
  readonly lastFailureMs: number;
}

/**
 * Backoff after failed logins, per username and over all usernames, and a cap
 * on concurrent password checks. A success resets both counters.
 */
export class LoginLimiter {
  private readonly byName = new Map<string, Streak>();
  private global: Streak = { failures: 0, lastFailureMs: 0 };
  private checking = 0;

  /** @param now - Clock in milliseconds; tests replace it. */
  constructor(private readonly now: () => number = Date.now) {}

  /** Seconds until `username` may try again; `0` when it may try now. */
  waitSeconds(username: string): number {
    return Math.max(this.waitOf(this.byName.get(username)), this.waitOf(this.global));
  }

  /** Takes a password-check slot; `false` when all are in use. */
  begin(): boolean {
    if (this.checking >= LOGIN_LIMITS.concurrentChecks) return false;
    this.checking += 1;
    return true;
  }

  /** Frees a slot taken by {@link begin}. */
  end(): void {
    this.checking = Math.max(0, this.checking - 1);
  }

  /** Counts a wrong username or password. */
  failed(username: string): void {
    const at = this.now();
    const previous = this.byName.get(username);
    this.byName.delete(username);
    if (this.byName.size >= LOGIN_LIMITS.trackedNames) {
      const oldest = this.byName.keys().next();
      if (!oldest.done) this.byName.delete(oldest.value);
    }
    this.byName.set(username, { failures: (previous?.failures ?? 0) + 1, lastFailureMs: at });
    this.global = { failures: this.global.failures + 1, lastFailureMs: at };
  }

  /** Clears the counters after a correct password. */
  succeeded(username: string): void {
    this.byName.delete(username);
    this.global = { failures: 0, lastFailureMs: 0 };
  }

  /** Seconds left of a streak's wait. */
  private waitOf(streak: Streak | undefined): number {
    if (!streak || streak.failures < LOGIN_LIMITS.freeFailures) return 0;
    const exponent = streak.failures - LOGIN_LIMITS.freeFailures + 1;
    const wait = Math.min(2 ** exponent, LOGIN_LIMITS.maxWaitSeconds) * 1000;
    return Math.max(0, Math.ceil((streak.lastFailureMs + wait - this.now()) / 1000));
  }
}
