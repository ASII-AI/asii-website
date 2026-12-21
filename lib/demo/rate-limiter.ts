import { isIP } from "node:net";
import type { EnvMap } from "@/lib/runtime-env";
import { isTrustedProxyEnabled } from "@/lib/demo/synthetic-session";

interface AttemptWindow {
  timestamps: number[];
  lastSeen: number;
}

const MAX_TRUSTED_PROXY_HOPS = 10;

export function getTrustedProxyHops(env: EnvMap = process.env): number {
  if (!isTrustedProxyEnabled(env)) {
    return 0;
  }
  const raw = (env.ASII_TRUSTED_PROXY_HOPS ?? "1").trim();
  if (!/^\d+$/.test(raw)) {
    return 0;
  }
  const hops = Number.parseInt(raw, 10);
  if (!Number.isInteger(hops) || hops < 1 || hops > MAX_TRUSTED_PROXY_HOPS) {
    return 0;
  }
  return hops;
}

function normalizeValidIp(raw: string): string | null {
  const trimmed = raw.trim().replace(/^\[|\]$/g, "");
  if (!trimmed || trimmed.length > 64) {
    return null;
  }
  return isIP(trimmed) !== 0 ? trimmed.toLowerCase() : null;
}

/**
 * Extracts a client IP rate-limit key using rightmost trusted-hop parsing so
 * attacker-controlled leftmost X-Forwarded-For values cannot bypass limits.
 */
export function resolveClientIpKey(
  request: Request,
  env: EnvMap = process.env,
): string {
  const trustedHops = getTrustedProxyHops(env);
  if (trustedHops <= 0) {
    return "ip:direct";
  }

  const xff = request.headers.get("x-forwarded-for");
  if (xff !== null && xff.trim().length > 0) {
    const parts = xff
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (parts.length > 0) {
      const targetIndex = Math.max(0, parts.length - trustedHops);
      const trustedIp = normalizeValidIp(parts[targetIndex]);
      return trustedIp ? `ip:${trustedIp}` : "ip:direct";
    }
  }

  const realIp = normalizeValidIp(request.headers.get("x-real-ip") ?? "");
  if (realIp) {
    return `ip:${realIp}`;
  }

  return "ip:direct";
}

export class SlidingWindowRateLimiter {
  private readonly store = new Map<string, AttemptWindow>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(maxAttempts = 5, windowMs = 5 * 60 * 1000, maxKeys = 1000) {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error("maxAttempts must be a positive integer");
    }
    if (!Number.isInteger(windowMs) || windowMs < 1) {
      throw new Error("windowMs must be a positive integer");
    }
    if (!Number.isInteger(maxKeys) || maxKeys < 1) {
      throw new Error("maxKeys must be a positive integer");
    }
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  get size(): number {
    return this.store.size;
  }

  pruneExpired(now = Date.now()): number {
    const cutoff = now - this.windowMs;
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
      if (entry.timestamps.length === 0) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  private evictIfFull(incomingKey: string, now: number): void {
    if (this.store.has(incomingKey) || this.store.size < this.maxKeys) {
      return;
    }
    this.pruneExpired(now);
    while (this.store.size >= this.maxKeys) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.store.delete(oldestKey);
    }
  }

  private touch(key: string, entry: AttemptWindow): void {
    this.store.delete(key);
    this.store.set(key, entry);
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
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
    if (entry.timestamps.length === 0) {
      this.store.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    entry.lastSeen = now;
    this.touch(key, entry);
    if (entry.timestamps.length >= this.maxAttempts) {
      const oldest = entry.timestamps[0];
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
    this.evictIfFull(key, now);
    const existing = this.store.get(key);
    const entry: AttemptWindow = existing
      ? {
          timestamps: existing.timestamps.filter((ts) => ts > cutoff),
          lastSeen: now,
        }
      : { timestamps: [], lastSeen: now };
    entry.timestamps.push(now);
    this.touch(key, entry);
  }

  consume(
    key: string,
    now = Date.now(),
  ): {
    allowed: boolean;
    retryAfterSeconds: number;
  } {
    const status = this.check(key, now);
    if (!status.allowed) {
      return status;
    }
    this.recordFailure(key, now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

export const reviewerPasscodeLimiter = new SlidingWindowRateLimiter(
  5,
  5 * 60 * 1000,
  1000,
);

export const reviewerGlobalPasscodeLimiter = new SlidingWindowRateLimiter(
  25,
  5 * 60 * 1000,
  16,
);

export const sessionStartLimiter = new SlidingWindowRateLimiter(
  20,
  5 * 60 * 1000,
  1000,
);

export const contactRateLimiter = new SlidingWindowRateLimiter(
  5,
  10 * 60 * 1000,
  1000,
);
