interface AttemptWindow {
  failures: number[];
}

export class SlidingWindowRateLimiter {
  private readonly store = new Map<string, AttemptWindow>();
  private readonly maxFailures: number;
  private readonly windowMs: number;

  constructor(maxFailures = 5, windowMs = 5 * 60 * 1000) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
  }

  check(
    key: string,
    now = Date.now(),
  ): {
    allowed: boolean;
    retryAfterSeconds: number;
  } {
    const cutoff = now - this.windowMs;
    const entry = this.store.get(key);
    if (!entry) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    entry.failures = entry.failures.filter((ts) => ts > cutoff);
    if (entry.failures.length === 0) {
      this.store.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.failures.length >= this.maxFailures) {
      const oldest = entry.failures[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - now) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(key: string, now = Date.now()): void {
    const cutoff = now - this.windowMs;
    const entry = this.store.get(key) ?? { failures: [] };
    entry.failures = entry.failures.filter((ts) => ts > cutoff);
    entry.failures.push(now);
    this.store.set(key, entry);
  }

  reset(key: string): void {
    this.store.delete(key);
  }
}

export const reviewerPasscodeLimiter = new SlidingWindowRateLimiter(
  5,
  5 * 60 * 1000,
);
