import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { EnvMap } from "@/lib/runtime-env";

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
const UPSTREAM_JWT_TTL_SECONDS = 60;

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
 * Always mints a fresh session ID (sid) and CSRF token to prevent session
 * fixation across privilege transitions while optionally preserving tenantId.
 */
export function createSyntheticSession(
  role: SyntheticRole = "analyst",
  existingTenantId?: string,
): SyntheticSession {
  const now = Math.floor(Date.now() / 1000);
  return {
    sid: randomUUID(),
    tenantId: existingTenantId ?? `demo-tenant-${randomUUID()}`,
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
      typeof parsed.tenantId !== "string" ||
      (parsed.role !== "analyst" && parsed.role !== "reviewer") ||
      typeof parsed.csrfToken !== "string" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) {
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

export function buildSetCookieHeader(
  signedValue: string,
  request: Request,
  env: EnvMap = process.env,
): string {
  const trustProxy = isTrustedProxyEnabled(env);
  const forwardedProto = trustProxy
    ? (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim()
    : "";
  const isHttps =
    request.url.startsWith("https://") || forwardedProto === "https";
  const directives = [
    `${SESSION_COOKIE_NAME}=${signedValue}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/api/demo",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttps) {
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

export function validateCsrfRequest(
  request: Request,
  session: SyntheticSession,
  env: EnvMap = process.env,
): { ok: true } | { ok: false; reason: string } {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return { ok: false, reason: "Cross-site fetch rejected" };
  }

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
        return { ok: false, reason: "Unsupported origin protocol" };
      }
      const expectedHost = resolveAuthoritativeHost(request, env);
      if (originUrl.host !== expectedHost) {
        return { ok: false, reason: "Origin mismatch" };
      }
    } catch {
      return { ok: false, reason: "Invalid request origin" };
    }
  }

  const token = request.headers.get(CSRF_HEADER_NAME) ?? "";
  if (!token || !safeEqualStrings(token, session.csrfToken)) {
    return { ok: false, reason: "Missing or invalid CSRF token" };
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

export function mintShortLivedUpstreamJwt(
  session: SyntheticSession,
  jwtSecret: string,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: `synthetic-${session.role}-${session.sid.slice(0, 8)}`,
      role: session.role,
      tenant_id: session.tenantId,
      iat: now,
      exp: now + UPSTREAM_JWT_TTL_SECONDS,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = base64UrlEncode(
    createHmac("sha256", jwtSecret).update(signingInput).digest(),
  );
  return `${signingInput}.${signature}`;
}
