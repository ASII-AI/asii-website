import {
  isCanonicalUuid,
  type SyntheticBackendConfig,
} from "@/lib/demo/synthetic-proxy-config";
import {
  readBoundedResponseText,
  type SyntheticRole,
  type SyntheticSession,
} from "@/lib/demo/synthetic-session";

export interface VerifiedUpstreamPrincipal {
  username: string;
  backendRole: string;
  tenantId: string;
}

interface CachedUpstreamToken {
  token: string;
  tenantId: string;
  role: SyntheticRole;
  expiresAtMs: number;
}

export type UpstreamAuthErrorCode =
  | "UPSTREAM_AUTH_UNAVAILABLE"
  | "UPSTREAM_AUTH_REJECTED"
  | "UPSTREAM_TENANT_FORBIDDEN"
  | "UPSTREAM_ROLE_MISMATCH";

export class UpstreamAuthError extends Error {
  readonly code: UpstreamAuthErrorCode;

  constructor(code: UpstreamAuthErrorCode) {
    super(code);
    this.name = "UpstreamAuthError";
    this.code = code;
  }
}

const DEFAULT_TOKEN_CACHE_TTL_MS = 25 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 5000;

export class BoundedUpstreamTokenCache {
  private readonly store = new Map<string, CachedUpstreamToken>();
  private readonly maxKeys: number;

  constructor(maxKeys = 1000) {
    this.maxKeys = maxKeys;
  }

  get size(): number {
    return this.store.size;
  }

  pruneExpired(nowMs = Date.now()): void {
    for (const [sid, entry] of this.store.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.store.delete(sid);
      }
    }
  }

  set(sid: string, entry: CachedUpstreamToken, nowMs = Date.now()): void {
    if (!this.store.has(sid) && this.store.size >= this.maxKeys) {
      this.pruneExpired(nowMs);
      while (this.store.size >= this.maxKeys) {
        const oldest = this.store.keys().next().value;
        if (oldest === undefined) break;
        this.store.delete(oldest);
      }
    }
    this.store.delete(sid);
    this.store.set(sid, entry);
  }

  get(
    sid: string,
    expectedTenantId: string,
    expectedRole: SyntheticRole,
    nowMs = Date.now(),
  ): string | null {
    const entry = this.store.get(sid);
    if (!entry) return null;
    if (entry.expiresAtMs <= nowMs) {
      this.store.delete(sid);
      return null;
    }
    if (entry.tenantId !== expectedTenantId || entry.role !== expectedRole) {
      this.store.delete(sid);
      return null;
    }
    this.store.delete(sid);
    this.store.set(sid, entry);
    return entry.token;
  }

  delete(sid: string): void {
    this.store.delete(sid);
  }

  clear(): void {
    this.store.clear();
  }
}

export const upstreamTokenCache = new BoundedUpstreamTokenCache(1000);

function isRoleCompatible(
  expectedRole: SyntheticRole,
  backendRole: string,
): boolean {
  if (expectedRole === "analyst") {
    return backendRole === "analyst";
  }
  // Matches Backend v1.3.2 require_roles("reviewer", "admin") on /review, /reopen, /reports
  return backendRole === "reviewer" || backendRole === "admin";
}

export async function verifyUpstreamPrincipal(
  baseUrl: string,
  bearerToken: string,
  expectedRole: SyntheticRole,
  allowedTenantIds: readonly string[],
  existingTenantId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VerifiedUpstreamPrincipal> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/auth/me`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
      redirect: "error",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamAuthError("UPSTREAM_AUTH_UNAVAILABLE");
  }

  if (!response.ok) {
    throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
  }

  const bounded = await readBoundedResponseText(response);
  if (!bounded.ok) {
    throw new UpstreamAuthError("UPSTREAM_AUTH_UNAVAILABLE");
  }

  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(bounded.text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Invalid JSON");
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
  }

  const username =
    typeof parsed.username === "string" ? parsed.username.trim() : "";
  const backendRole =
    typeof parsed.role === "string" ? parsed.role.trim().toLowerCase() : "";
  const tenantId =
    typeof parsed.tenant_id === "string"
      ? parsed.tenant_id.trim().toLowerCase()
      : "";

  if (!username || !backendRole) {
    throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
  }
  if (!isRoleCompatible(expectedRole, backendRole)) {
    throw new UpstreamAuthError("UPSTREAM_ROLE_MISMATCH");
  }
  if (!isCanonicalUuid(tenantId) || !allowedTenantIds.includes(tenantId)) {
    throw new UpstreamAuthError("UPSTREAM_TENANT_FORBIDDEN");
  }
  if (existingTenantId && tenantId !== existingTenantId.toLowerCase()) {
    throw new UpstreamAuthError("UPSTREAM_TENANT_FORBIDDEN");
  }

  return {
    username,
    backendRole,
    tenantId,
  };
}

async function exchangeBackendToken(
  baseUrl: string,
  username: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const form = new URLSearchParams();
  form.set("username", username);
  form.set("password", password);

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/auth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      redirect: "error",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamAuthError("UPSTREAM_AUTH_UNAVAILABLE");
  }

  if (!response.ok) {
    throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
  }

  const bounded = await readBoundedResponseText(response);
  if (!bounded.ok) {
    throw new UpstreamAuthError("UPSTREAM_AUTH_UNAVAILABLE");
  }

  try {
    const data = JSON.parse(bounded.text) as Record<string, unknown>;
    const token =
      typeof data.access_token === "string" ? data.access_token.trim() : "";
    if (!token) {
      throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
    }
    return token;
  } catch (err) {
    if (err instanceof UpstreamAuthError) {
      throw err;
    }
    throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
  }
}

export async function acquireAndVerifyUpstreamToken(
  config: SyntheticBackendConfig,
  role: SyntheticRole,
  existingTenantId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ token: string; principal: VerifiedUpstreamPrincipal }> {
  let token: string;

  if (config.authMode === "preissued_backend_token") {
    token =
      role === "reviewer"
        ? (config.reviewerToken ?? "")
        : (config.analystToken ?? "");
    if (!token) {
      throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
    }
  } else {
    const username =
      role === "reviewer" ? config.reviewerUsername : config.analystUsername;
    const password =
      role === "reviewer" ? config.reviewerPassword : config.analystPassword;
    if (!username || !password) {
      throw new UpstreamAuthError("UPSTREAM_AUTH_REJECTED");
    }
    token = await exchangeBackendToken(
      config.baseUrl,
      username,
      password,
      fetchImpl,
    );
  }

  const principal = await verifyUpstreamPrincipal(
    config.baseUrl,
    token,
    role,
    config.allowedTenantIds,
    existingTenantId,
    fetchImpl,
  );

  return { token, principal };
}

export function bindUpstreamTokenToSession(
  session: SyntheticSession,
  token: string,
  nowMs = Date.now(),
): void {
  const sessionExpiryMs = session.exp * 1000;
  const expiresAtMs = Math.min(
    sessionExpiryMs,
    nowMs + DEFAULT_TOKEN_CACHE_TTL_MS,
  );
  upstreamTokenCache.set(
    session.sid,
    {
      token,
      tenantId: session.tenantId,
      role: session.role,
      expiresAtMs,
    },
    nowMs,
  );
}

export async function resolveUpstreamTokenForSession(
  session: SyntheticSession,
  config: SyntheticBackendConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!config.allowedTenantIds.includes(session.tenantId)) {
    throw new UpstreamAuthError("UPSTREAM_TENANT_FORBIDDEN");
  }

  const cached = upstreamTokenCache.get(
    session.sid,
    session.tenantId,
    session.role,
  );
  if (cached) {
    return cached;
  }

  const { token } = await acquireAndVerifyUpstreamToken(
    config,
    session.role,
    session.tenantId,
    fetchImpl,
  );
  bindUpstreamTokenToSession(session, token);
  return token;
}

export function revokeUpstreamTokenForSession(sid: string): void {
  upstreamTokenCache.delete(sid);
}
