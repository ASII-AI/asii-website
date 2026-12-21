import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { EnvMap } from "@/lib/runtime-env";
import { isCanonicalUuid } from "@/lib/demo/synthetic-proxy-config";

export type SyntheticRole = "analyst" | "reviewer";

export interface SyntheticSession {
  sid: string;
  tenantId: string;
  role: SyntheticRole;
  csrfToken: string;
  iat: number;
  exp: number;
}

export const SESSION_COOKIE_NAME = "asii_demo_session";
export const CSRF_HEADER_NAME = "x-asii-csrf";
export const MAX_PROXY_REQUEST_BYTES = 64 * 1024;
export const MAX_PROXY_RESPONSE_BYTES = 1024 * 1024;
const SESSION_TTL_SECONDS = 30 * 60;

export class BoundedSessionRevocationStore {
  private readonly store = new Map<string, number>();
  private readonly maxKeys: number;

  constructor(maxKeys = 2000) {
    this.maxKeys = maxKeys;
  }

  get size(): number {
    return this.store.size;
  }

  pruneExpired(nowSeconds = Math.floor(Date.now() / 1000)): void {
    for (const [sid, exp] of this.store.entries()) {
      if (exp <= nowSeconds) {
        this.store.delete(sid);
      }
    }
  }

  revoke(
    sid: string,
    expSeconds: number,
    nowSeconds = Math.floor(Date.now() / 1000),
  ): void {
    if (expSeconds <= nowSeconds) {
      return;
    }
    if (!this.store.has(sid) && this.store.size >= this.maxKeys) {
      this.pruneExpired(nowSeconds);
      while (this.store.size >= this.maxKeys) {
        const oldest = this.store.keys().next().value;
        if (oldest === undefined) break;
        this.store.delete(oldest);
      }
    }
    this.store.delete(sid);
    this.store.set(sid, expSeconds);
  }

  isRevoked(sid: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
    const exp = this.store.get(sid);
    if (exp === undefined) {
      return false;
    }
    if (exp <= nowSeconds) {
      this.store.delete(sid);
      return false;
    }
    return true;
  }

  clear(): void {
    this.store.clear();
  }
}

export const sessionRevocationStore = new BoundedSessionRevocationStore(2000);

export function isTrustedProxyEnabled(env: EnvMap = process.env): boolean {
  return (env.ASII_TRUST_PROXY ?? "false").trim().toLowerCase() === "true";
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad =
    normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, "base64").toString("utf8");
}

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Mints a fresh frontend session ID (sid) and CSRF token bound strictly to a
 * backend-verified, canonical 36-character UUID tenant identifier.
 */
export function createSyntheticSession(
  role: SyntheticRole,
  tenantId: string,
): SyntheticSession {
  const normalizedTenant = tenantId.trim().toLowerCase();
  if (!isCanonicalUuid(normalizedTenant)) {
    throw new Error("Session tenantId must be a canonical 36-character UUID.");
  }
  const now = Math.floor(Date.now() / 1000);
  return {
    sid: randomUUID(),
    tenantId: normalizedTenant,
    role,
    csrfToken: randomBytes(24).toString("hex"),
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
}

export function signSessionCookie(
  session: SyntheticSession,
  sessionSecret: string,
): string {
  const payload = base64UrlEncode(JSON.stringify(session));
  const sig = base64UrlEncode(
    createHmac("sha256", sessionSecret).update(payload).digest(),
  );
  return `${payload}.${sig}`;
}

export function verifySessionCookie(
  rawCookie: string | undefined,
  sessionSecret: string,
): SyntheticSession | null {
  if (!rawCookie) return null;
  const parts = rawCookie.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = base64UrlEncode(
    createHmac("sha256", sessionSecret).update(payload).digest(),
  );
  if (!safeEqualStrings(sig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      base64UrlDecode(payload),
    ) as Partial<SyntheticSession>;
    if (
      typeof parsed.sid !== "string" ||
      !isCanonicalUuid(parsed.sid) ||
      typeof parsed.tenantId !== "string" ||
      !isCanonicalUuid(parsed.tenantId) ||
      (parsed.role !== "analyst" && parsed.role !== "reviewer") ||
      typeof parsed.csrfToken !== "string" ||
      parsed.csrfToken.length < 32 ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) {
      return null;
    }
    if (sessionRevocationStore.isRevoked(parsed.sid, now)) {
      return null;
    }
    return parsed as SyntheticSession;
  } catch {
    return null;
  }
}

export function extractCookie(
  cookieHeader: string | null,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      return pair.slice(idx + 1).trim();
    }
  }
  return undefined;
}

function isHttpsRequest(request: Request, env: EnvMap = process.env): boolean {
  const trustProxy = isTrustedProxyEnabled(env);
  const forwardedProto = trustProxy
    ? (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim()
    : "";
  return request.url.startsWith("https://") || forwardedProto === "https";
}

export function buildSetCookieHeader(
  signedValue: string,
  request: Request,
  env: EnvMap = process.env,
): string {
  const directives = [
    `${SESSION_COOKIE_NAME}=${signedValue}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/api/demo",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttpsRequest(request, env)) {
    directives.push("Secure");
  }
  return directives.join("; ");
}

export function buildClearCookieHeader(
  request: Request,
  env: EnvMap = process.env,
): string {
  const directives = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/api/demo",
    "Max-Age=0",
  ];
  if (isHttpsRequest(request, env)) {
    directives.push("Secure");
  }
  return directives.join("; ");
}

export function resolveAuthoritativeHost(
  request: Request,
  env: EnvMap = process.env,
): string {
  if (isTrustedProxyEnabled(env)) {
    const forwardedHost = request.headers
      .get("x-forwarded-host")
      ?.split(",")[0]
      ?.trim();
    if (forwardedHost) {
      return forwardedHost;
    }
  }
  return request.headers.get("host")?.trim() || new URL(request.url).host;
}

export function validateSameOriginHeaders(
  request: Request,
  env: EnvMap = process.env,
): { ok: true } | { ok: false; code: "CSRF_REJECTED" } {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return { ok: false, code: "CSRF_REJECTED" };
  }

  const expectedHost = resolveAuthoritativeHost(request, env);
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
        return { ok: false, code: "CSRF_REJECTED" };
      }
      if (originUrl.host !== expectedHost) {
        return { ok: false, code: "CSRF_REJECTED" };
      }
    } catch {
      return { ok: false, code: "CSRF_REJECTED" };
    }
    return { ok: true };
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      const refererUrl = new URL(referer);
      if (
        (refererUrl.protocol !== "http:" && refererUrl.protocol !== "https:") ||
        refererUrl.host !== expectedHost
      ) {
        return { ok: false, code: "CSRF_REJECTED" };
      }
    } catch {
      return { ok: false, code: "CSRF_REJECTED" };
    }
  }

  return { ok: true };
}

export function validateCsrfRequest(
  request: Request,
  session: SyntheticSession,
  env: EnvMap = process.env,
): { ok: true } | { ok: false; code: "CSRF_REJECTED" } {
  const sameOrigin = validateSameOriginHeaders(request, env);
  if (!sameOrigin.ok) {
    return sameOrigin;
  }

  const token = request.headers.get(CSRF_HEADER_NAME) ?? "";
  if (!token || !safeEqualStrings(token, session.csrfToken)) {
    return { ok: false, code: "CSRF_REJECTED" };
  }
  return { ok: true };
}

export async function readBoundedText(
  request: Request,
  maxBytes = MAX_PROXY_REQUEST_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: 413 }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413 };
    }
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    return { ok: false, status: 413 };
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(buf) };
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes = MAX_PROXY_RESPONSE_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: 502 }> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 502 };
    }
  }
  const buf = await response.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    return { ok: false, status: 502 };
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(buf) };
}
