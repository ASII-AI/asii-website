import { NextResponse } from "next/server";
import { getDemoMode } from "@/lib/runtime-env";
import { loadSyntheticBackendConfig } from "@/lib/demo/synthetic-proxy-config";
import {
  buildSetCookieHeader,
  createSyntheticSession,
  extractCookie,
  safeEqualStrings,
  SESSION_COOKIE_NAME,
  signSessionCookie,
  validateCsrfRequest,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";

export const dynamic = "force-dynamic";

function noStoreJson(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
      ...extraHeaders,
    },
  });
}

export async function GET(request: Request) {
  const mode = getDemoMode();
  if (mode !== "synthetic_api") {
    return noStoreJson({
      mode,
      authenticated: false,
      message: "Client mock mode active; synthetic API session disabled.",
    });
  }

  let config;
  try {
    config = loadSyntheticBackendConfig();
  } catch (error) {
    return noStoreJson(
      {
        mode,
        error: "SYNTHETIC_CONFIG_INVALID",
        detail:
          error instanceof Error ? error.message : "Invalid configuration",
      },
      503,
    );
  }

  const rawCookie = extractCookie(
    request.headers.get("cookie"),
    SESSION_COOKIE_NAME,
  );
  const session = verifySessionCookie(rawCookie, config.sessionSecret);
  if (!session) {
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
  const mode = getDemoMode();
  if (mode !== "synthetic_api") {
    return noStoreJson(
      {
        error: "MOCK_MODE_ACTIVE",
        mode,
        detail: "Synthetic API sessions require ASII_DEMO_MODE=synthetic_api.",
      },
      409,
    );
  }

  let config;
  try {
    config = loadSyntheticBackendConfig();
  } catch (error) {
    return noStoreJson(
      {
        error: "SYNTHETIC_CONFIG_INVALID",
        detail:
          error instanceof Error ? error.message : "Invalid configuration",
      },
      503,
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return noStoreJson({ error: "INVALID_JSON" }, 400);
  }

  // Never allow client-controlled role or admin self-elevation fields
  if ("role" in body || "tenant_id" in body || "is_admin" in body) {
    return noStoreJson(
      {
        error: "FORBIDDEN_PRIVILEGE_FIELD",
        detail: "Client-controlled role or tenant fields are forbidden.",
      },
      403,
    );
  }

  const action = typeof body.action === "string" ? body.action : "";
  const rawCookie = extractCookie(
    request.headers.get("cookie"),
    SESSION_COOKIE_NAME,
  );
  const existing = verifySessionCookie(rawCookie, config.sessionSecret);

  if (action === "start_analyst") {
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return noStoreJson({ error: "CSRF_REJECTED" }, 403);
    }
    const session = createSyntheticSession("analyst");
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
      { "Set-Cookie": buildSetCookieHeader(signed, request.url) },
    );
  }

  if (action === "elevate_reviewer") {
    if (!existing) {
      return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
    }
    const csrf = validateCsrfRequest(request, existing);
    if (!csrf.ok) {
      return noStoreJson({ error: "CSRF_REJECTED", detail: csrf.reason }, 403);
    }
    const passcode = typeof body.passcode === "string" ? body.passcode : "";
    if (!passcode || !safeEqualStrings(passcode, config.reviewerPasscode)) {
      return noStoreJson(
        {
          error: "REVIEWER_AUTHORIZATION_DENIED",
          detail: "Valid server-verified reviewer passcode is required.",
        },
        403,
      );
    }
    const elevated = createSyntheticSession(
      "reviewer",
      existing.tenantId,
      existing.sid,
    );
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
      { "Set-Cookie": buildSetCookieHeader(signed, request.url) },
    );
  }

  if (action === "step_down_analyst") {
    if (!existing) {
      return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
    }
    const csrf = validateCsrfRequest(request, existing);
    if (!csrf.ok) {
      return noStoreJson({ error: "CSRF_REJECTED", detail: csrf.reason }, 403);
    }
    const downgraded = createSyntheticSession(
      "analyst",
      existing.tenantId,
      existing.sid,
    );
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
      { "Set-Cookie": buildSetCookieHeader(signed, request.url) },
    );
  }

  return noStoreJson(
    {
      error: "UNSUPPORTED_SESSION_ACTION",
      detail:
        "Allowed actions: start_analyst, elevate_reviewer, step_down_analyst.",
    },
    400,
  );
}
