import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDemoMode } from "@/lib/runtime-env";
import { loadSyntheticBackendConfig } from "@/lib/demo/synthetic-proxy-config";
import {
  extractCookie,
  SESSION_COOKIE_NAME,
  validateCsrfRequest,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";
import {
  resolveUpstreamTokenForSession,
  UpstreamAuthError,
} from "@/lib/demo/upstream-auth";

export const dynamic = "force-dynamic";

function noStoreJson(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, max-age=0", ...extraHeaders },
  });
}

function methodNotAllowed() {
  return noStoreJson({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "POST" });
}

export const GET = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = methodNotAllowed;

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
        fallback_permitted: false,
      },
      409,
    );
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
  const session = verifySessionCookie(rawCookie, config.sessionSecret);
  if (!session) {
    return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
  }

  const csrf = validateCsrfRequest(request, session);
  if (!csrf.ok) {
    return noStoreJson({ error: csrf.code }, 403);
  }

  let bearerToken: string;
  try {
    bearerToken = await resolveUpstreamTokenForSession(session, config);
  } catch (err) {
    if (err instanceof UpstreamAuthError) {
      const status =
        err.code === "UPSTREAM_AUTH_UNAVAILABLE"
          ? 503
          : err.code === "UPSTREAM_TENANT_FORBIDDEN" ||
              err.code === "UPSTREAM_ROLE_MISMATCH"
            ? 403
            : 401;
      return noStoreJson({ error: err.code }, status);
    }
    return noStoreJson({ error: "SYNTHETIC_BACKEND_UNAVAILABLE" }, 503);
  }

  const resetNonce = randomUUID().slice(0, 8);

  try {
    const caseRes = await fetch(`${config.baseUrl}/cases/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: `ASII-TR-001 Synthetic Evaluation (${resetNonce})`,
        description:
          "Deterministic synthetic trade-corridor anomaly case; non-production evaluation only.",
        subject_name: "Synthetic Counterparty Alpha-001",
        subject_type: "entity",
        jurisdiction: "TJ",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });

    if (!caseRes.ok) {
      return noStoreJson(
        {
          error: "SYNTHETIC_RESET_FAILED",
          upstream_status: caseRes.status,
          mode: "synthetic_api",
          fallback_permitted: false,
        },
        502,
      );
    }

    const createdCase = (await caseRes.json()) as { id: string };

    const evidenceRes = await fetch(`${config.baseUrl}/evidence/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        case_id: createdCase.id,
        evidence_type: "DOCUMENT",
        source: "synthetic-sig-102-corridor-monitor",
        content:
          "SIG-102 / EV-002 synthetic documentary evidence: split trade-finance settlements across high-risk transit corridor (synthetic data only).",
        confidence: 0.85,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });

    if (!evidenceRes.ok) {
      return noStoreJson(
        {
          error: "SYNTHETIC_RESET_EVIDENCE_FAILED",
          upstream_status: evidenceRes.status,
          mode: "synthetic_api",
          fallback_permitted: false,
        },
        502,
      );
    }

    const createdEvidence = await evidenceRes.json();

    return noStoreJson(
      {
        reset: true,
        mode: "synthetic_api",
        synthetic: true,
        tenant_id: session.tenantId,
        case: createdCase,
        evidence: createdEvidence,
      },
      201,
    );
  } catch {
    return noStoreJson(
      {
        error: "SYNTHETIC_BACKEND_UNAVAILABLE",
        mode: "synthetic_api",
        fallback_permitted: false,
      },
      503,
    );
  }
}
