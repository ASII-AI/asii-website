import { NextResponse } from "next/server";
import { getDemoMode } from "@/lib/runtime-env";
import { loadSyntheticBackendConfig } from "@/lib/demo/synthetic-proxy-config";
import {
  resolveClientIpKey,
  reviewerGlobalPasscodeLimiter,
  reviewerPasscodeLimiter,
  sessionStartLimiter,
} from "@/lib/demo/rate-limiter";
import {
  buildClearCookieHeader,
  buildSetCookieHeader,
  createSyntheticSession,
  extractCookie,
  readBoundedText,
  safeEqualStrings,
  SESSION_COOKIE_NAME,
  sessionRevocationStore,
  signSessionCookie,
  validateCsrfRequest,
  validateSameOriginHeaders,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";
import {
  acquireAndVerifyUpstreamToken,
  bindUpstreamTokenToSession,
  revokeUpstreamTokenForSession,
  UpstreamAuthError,
} from "@/lib/demo/upstream-auth";

export const dynamic = "force-dynamic";

const GLOBAL_REVIEWER_RATE_KEY = "reviewer:global";

function noStoreJson(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
      ...extraHeaders,
    },
  });
}

function methodNotAllowed() {
  return noStoreJson({ error: "METHOD_NOT_ALLOWED" }, 405, {
    Allow: "GET, POST, DELETE",
  });
}

function mapUpstreamAuthError(err: unknown) {
  if (err instanceof UpstreamAuthError) {
    if (err.code === "UPSTREAM_AUTH_UNAVAILABLE") {
      return noStoreJson(
        {
          error: "SYNTHETIC_BACKEND_UNAVAILABLE",
          mode: "synthetic_api",
          fallback_permitted: false,
        },
        503,
      );
    }
    if (
      err.code === "UPSTREAM_TENANT_FORBIDDEN" ||
      err.code === "UPSTREAM_ROLE_MISMATCH"
    ) {
      return noStoreJson({ error: err.code }, 403);
    }
    return noStoreJson({ error: "UPSTREAM_AUTH_REJECTED" }, 401);
  }
  return noStoreJson({ error: "SYNTHETIC_BACKEND_UNAVAILABLE" }, 503);
}

export async function GET(request: Request) {
  let mode;
  try {
    mode = getDemoMode();
  } catch {
    return noStoreJson({ error: "RUNTIME_CONFIG_INVALID" }, 503);
  }

  if (mode !== "synthetic_api") {
    return noStoreJson({
      mode,
      authenticated: false,
    });
  }

  let config;
  try {
    config = loadSyntheticBackendConfig();
  } catch {
    return noStoreJson(
      {
        mode,
        error: "SYNTHETIC_CONFIG_INVALID",
      },
      503,
    );
  }

  const rawCookie = extractCookie(
    request.headers.get("cookie"),
    SESSION_COOKIE_NAME,
  );
  const session = verifySessionCookie(rawCookie, config.sessionSecret);
  if (!session || !config.allowedTenantIds.includes(session.tenantId)) {
    return noStoreJson({
      mode,
      authenticated: false,
    });
  }

  return noStoreJson({
    mode,
    authenticated: true,
    session_id: session.sid,
    tenant_id: session.tenantId,
    role: session.role,
    csrf_token: session.csrfToken,
    expires_at: new Date(session.exp * 1000).toISOString(),
  });
}

export async function POST(request: Request) {
  let mode;
  try {
    mode = getDemoMode();
  } catch {
    return noStoreJson({ error: "RUNTIME_CONFIG_INVALID" }, 503);
  }

  if (mode !== "synthetic_api") {
    return noStoreJson(
      {
        error: "MOCK_MODE_ACTIVE",
        mode,
      },
      409,
    );
  }

  let config;
  try {
    config = loadSyntheticBackendConfig();
  } catch {
    return noStoreJson(
      {
        error: "SYNTHETIC_CONFIG_INVALID",
      },
      503,
    );
  }

  const bounded = await readBoundedText(request);
  if (!bounded.ok) {
    return noStoreJson({ error: "PAYLOAD_TOO_LARGE" }, 413);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(bounded.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return noStoreJson({ error: "INVALID_JSON" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return noStoreJson({ error: "INVALID_JSON" }, 400);
  }

  if (
    "role" in body ||
    "tenant_id" in body ||
    "is_admin" in body ||
    "actor" in body ||
    "actor_role" in body
  ) {
    return noStoreJson({ error: "FORBIDDEN_PRIVILEGE_FIELD" }, 403);
  }

  const action = typeof body.action === "string" ? body.action : "";
  const rawCookie = extractCookie(
    request.headers.get("cookie"),
    SESSION_COOKIE_NAME,
  );
  const existing = verifySessionCookie(rawCookie, config.sessionSecret);
  const clientIpKey = resolveClientIpKey(request);

  if (action === "start_analyst") {
    const sameOrigin = validateSameOriginHeaders(request);
    if (!sameOrigin.ok) {
      return noStoreJson({ error: sameOrigin.code }, 403);
    }

    const startRate = sessionStartLimiter.consume(`start:${clientIpKey}`);
    if (!startRate.allowed) {
      return noStoreJson({ error: "RATE_LIMIT_EXCEEDED" }, 429, {
        "Retry-After": String(startRate.retryAfterSeconds),
      });
    }

    let acquired;
    try {
      acquired = await acquireAndVerifyUpstreamToken(config, "analyst");
    } catch (err) {
      return mapUpstreamAuthError(err);
    }

    if (existing) {
      sessionRevocationStore.revoke(existing.sid, existing.exp);
      revokeUpstreamTokenForSession(existing.sid);
    }

    const session = createSyntheticSession(
      "analyst",
      acquired.principal.tenantId,
    );
    bindUpstreamTokenToSession(session, acquired.token);
    const signed = signSessionCookie(session, config.sessionSecret);
    return noStoreJson(
      {
        mode,
        authenticated: true,
        session_id: session.sid,
        tenant_id: session.tenantId,
        role: session.role,
        csrf_token: session.csrfToken,
      },
      201,
      { "Set-Cookie": buildSetCookieHeader(signed, request) },
    );
  }

  if (action === "elevate_reviewer") {
    if (!existing) {
      return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
    }
    const csrf = validateCsrfRequest(request, existing);
    if (!csrf.ok) {
      return noStoreJson({ error: csrf.code }, 403);
    }

    const ipRateKey = `reviewer:${clientIpKey}`;
    const ipRate = reviewerPasscodeLimiter.check(ipRateKey);
    if (!ipRate.allowed) {
      return noStoreJson({ error: "RATE_LIMIT_EXCEEDED" }, 429, {
        "Retry-After": String(ipRate.retryAfterSeconds),
      });
    }

    const globalRate = reviewerGlobalPasscodeLimiter.check(
      GLOBAL_REVIEWER_RATE_KEY,
    );
    if (!globalRate.allowed) {
      return noStoreJson({ error: "RATE_LIMIT_EXCEEDED" }, 429, {
        "Retry-After": String(globalRate.retryAfterSeconds),
      });
    }

    const passcode = typeof body.passcode === "string" ? body.passcode : "";
    if (!passcode || !safeEqualStrings(passcode, config.reviewerPasscode)) {
      reviewerPasscodeLimiter.recordFailure(ipRateKey);
      reviewerGlobalPasscodeLimiter.recordFailure(GLOBAL_REVIEWER_RATE_KEY);
      return noStoreJson({ error: "REVIEWER_AUTHORIZATION_DENIED" }, 403);
    }

    let acquired;
    try {
      acquired = await acquireAndVerifyUpstreamToken(
        config,
        "reviewer",
        existing.tenantId,
      );
    } catch (err) {
      return mapUpstreamAuthError(err);
    }

    reviewerPasscodeLimiter.reset(ipRateKey);
    sessionRevocationStore.revoke(existing.sid, existing.exp);
    revokeUpstreamTokenForSession(existing.sid);

    const elevated = createSyntheticSession(
      "reviewer",
      acquired.principal.tenantId,
    );
    bindUpstreamTokenToSession(elevated, acquired.token);
    const signed = signSessionCookie(elevated, config.sessionSecret);
    return noStoreJson(
      {
        mode,
        authenticated: true,
        session_id: elevated.sid,
        tenant_id: elevated.tenantId,
        role: elevated.role,
        csrf_token: elevated.csrfToken,
      },
      200,
      { "Set-Cookie": buildSetCookieHeader(signed, request) },
    );
  }

  if (action === "step_down_analyst") {
    if (!existing) {
      return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
    }
    const csrf = validateCsrfRequest(request, existing);
    if (!csrf.ok) {
      return noStoreJson({ error: csrf.code }, 403);
    }

    let acquired;
    try {
      acquired = await acquireAndVerifyUpstreamToken(
        config,
        "analyst",
        existing.tenantId,
      );
    } catch (err) {
      return mapUpstreamAuthError(err);
    }

    sessionRevocationStore.revoke(existing.sid, existing.exp);
    revokeUpstreamTokenForSession(existing.sid);

    const downgraded = createSyntheticSession(
      "analyst",
      acquired.principal.tenantId,
    );
    bindUpstreamTokenToSession(downgraded, acquired.token);
    const signed = signSessionCookie(downgraded, config.sessionSecret);
    return noStoreJson(
      {
        mode,
        authenticated: true,
        session_id: downgraded.sid,
        tenant_id: downgraded.tenantId,
        role: downgraded.role,
        csrf_token: downgraded.csrfToken,
      },
      200,
      { "Set-Cookie": buildSetCookieHeader(signed, request) },
    );
  }

  if (action === "logout") {
    if (!existing) {
      return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
    }
    const csrf = validateCsrfRequest(request, existing);
    if (!csrf.ok) {
      return noStoreJson({ error: csrf.code }, 403);
    }
    sessionRevocationStore.revoke(existing.sid, existing.exp);
    revokeUpstreamTokenForSession(existing.sid);
    return noStoreJson(
      {
        mode,
        authenticated: false,
        logged_out: true,
      },
      200,
      { "Set-Cookie": buildClearCookieHeader(request) },
    );
  }

  return noStoreJson({ error: "UNSUPPORTED_SESSION_ACTION" }, 400);
}

export async function DELETE(request: Request) {
  let mode;
  try {
    mode = getDemoMode();
  } catch {
    return noStoreJson({ error: "RUNTIME_CONFIG_INVALID" }, 503);
  }

  if (mode !== "synthetic_api") {
    return noStoreJson({ error: "MOCK_MODE_ACTIVE", mode }, 409);
  }

  let config;
  try {
    config = loadSyntheticBackendConfig();
  } catch {
    return noStoreJson({ error: "SYNTHETIC_CONFIG_INVALID" }, 503);
  }

  const rawCookie = extractCookie(
    request.headers.get("cookie"),
    SESSION_COOKIE_NAME,
  );
  const existing = verifySessionCookie(rawCookie, config.sessionSecret);
  if (!existing) {
    return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
  }

  const csrf = validateCsrfRequest(request, existing);
  if (!csrf.ok) {
    return noStoreJson({ error: csrf.code }, 403);
  }

  sessionRevocationStore.revoke(existing.sid, existing.exp);
  revokeUpstreamTokenForSession(existing.sid);

  return noStoreJson(
    {
      mode,
      authenticated: false,
      logged_out: true,
    },
    200,
    { "Set-Cookie": buildClearCookieHeader(request) },
  );
}

export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const OPTIONS = methodNotAllowed;
