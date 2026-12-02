import { NextResponse } from "next/server";
import { getDemoMode } from "@/lib/runtime-env";
import { loadSyntheticBackendConfig } from "@/lib/demo/synthetic-proxy-config";
import {
  resolveAllowlistedRoute,
  sanitizeClientBody,
} from "@/lib/demo/synthetic-proxy-routes";
import {
  extractCookie,
  mintShortLivedUpstreamJwt,
  readBoundedResponseText,
  readBoundedText,
  SESSION_COOKIE_NAME,
  validateCsrfRequest,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";

export const dynamic = "force-dynamic";

function noStoreJson(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, max-age=0", ...extraHeaders },
  });
}

function methodNotAllowed() {
  return noStoreJson({ error: "METHOD_NOT_ALLOWED" }, 405, {
    Allow: "GET, POST",
  });
}

async function handleProxy(
  request: Request,
  method: "GET" | "POST",
  segments: string[],
) {
  const mode = getDemoMode();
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

  const rawUrlLower = request.url.toLowerCase();
  if (rawUrlLower.includes("%2e") || rawUrlLower.includes("..")) {
    return noStoreJson({ error: "INVALID_ROUTE_PATH" }, 400);
  }

  const resolved = resolveAllowlistedRoute(method, segments);
  if (!resolved) {
    return noStoreJson(
      { error: "ROUTE_NOT_ALLOWLISTED", method, path: segments.join("/") },
      403,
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

  const rawCookie = extractCookie(
    request.headers.get("cookie"),
    SESSION_COOKIE_NAME,
  );
  const session = verifySessionCookie(rawCookie, config.sessionSecret);
  if (!session) {
    return noStoreJson({ error: "NOT_AUTHENTICATED" }, 401);
  }

  if (method === "POST") {
    const csrf = validateCsrfRequest(request, session);
    if (!csrf.ok) {
      return noStoreJson({ error: "CSRF_REJECTED", detail: csrf.reason }, 403);
    }
  }

  let forwardBody: string | undefined;
  if (method === "POST") {
    const bounded = await readBoundedText(request);
    if (!bounded.ok) {
      return noStoreJson({ error: "PAYLOAD_TOO_LARGE" }, 413);
    }
    if (bounded.text.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(bounded.text);
      } catch {
        return noStoreJson({ error: "INVALID_JSON" }, 400);
      }
      const cleaned = sanitizeClientBody(parsed);
      if (!cleaned) {
        return noStoreJson({ error: "INVALID_JSON_OBJECT" }, 400);
      }
      forwardBody = JSON.stringify(cleaned);
    }
  }

  const jwt = mintShortLivedUpstreamJwt(session, config.jwtSecret);
  const upstreamUrl = `${config.baseUrl}${resolved.upstreamPath}`;

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: {
        Authorization: `Bearer ${jwt}`,
        ...(forwardBody ? { "Content-Type": "application/json" } : {}),
      },
      ...(forwardBody ? { body: forwardBody } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });

    const boundedRes = await readBoundedResponseText(upstreamRes);
    if (!boundedRes.ok) {
      return noStoreJson({ error: "UPSTREAM_RESPONSE_TOO_LARGE" }, 502);
    }

    const contentType = upstreamRes.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? JSON.parse(boundedRes.text)
      : { raw: boundedRes.text };

    if (
      resolved.isReportGenerate &&
      upstreamRes.ok &&
      payload &&
      typeof payload === "object"
    ) {
      return noStoreJson(
        {
          ...(payload as Record<string, unknown>),
          provenance: {
            mode: "synthetic_api",
            synthetic: true,
            genuine_backend_report: true,
            export_format: "application/json",
            pdf_docx_generated: false,
            report_source: "asii-backend/synthetic_demo",
            case_id: resolved.caseId,
            tenant_id: session.tenantId,
            generated_by_role: session.role,
            generated_at_utc: new Date().toISOString(),
            disclaimer:
              "SYNTHETIC EVALUATION REPORT DATA (JSON) — NON-PRODUCTION; NO REAL FINANCIAL DATA",
          },
        },
        upstreamRes.status,
      );
    }

    return noStoreJson(payload, upstreamRes.status);
  } catch {
    return noStoreJson(
      {
        error: "SYNTHETIC_BACKEND_UNAVAILABLE",
        mode: "synthetic_api",
        fallback_permitted: false,
        detail:
          "Isolated local synthetic backend is unreachable. Silent fallback to mock data is disabled.",
      },
      503,
    );
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ route: string[] }> },
) {
  const { route } = await context.params;
  return handleProxy(request, "GET", route ?? []);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ route: string[] }> },
) {
  const { route } = await context.params;
  return handleProxy(request, "POST", route ?? []);
}

export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = methodNotAllowed;
