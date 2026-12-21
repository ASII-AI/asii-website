import { NextResponse } from "next/server";
import {
  isHoneypotSubmission,
  MAX_CONTACT_REQUEST_BYTES,
  parseContactSubmission,
  validateCrmWebhookUrl,
} from "@/lib/contact";
import {
  contactRateLimiter,
  resolveClientIpKey,
} from "@/lib/demo/rate-limiter";
import { readBoundedText } from "@/lib/demo/synthetic-session";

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

function methodNotAllowed() {
  return noStoreJson({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405, {
    Allow: "POST",
  });
}

export const GET = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = methodNotAllowed;

export async function POST(request: Request) {
  const ipKey = `contact:${resolveClientIpKey(request)}`;
  const rate = contactRateLimiter.consume(ipKey);
  if (!rate.allowed) {
    return noStoreJson({ ok: false, error: "RATE_LIMIT_EXCEEDED" }, 429, {
      "Retry-After": String(rate.retryAfterSeconds),
    });
  }

  const bounded = await readBoundedText(request, MAX_CONTACT_REQUEST_BYTES);
  if (!bounded.ok) {
    return noStoreJson({ ok: false, error: "PAYLOAD_TOO_LARGE" }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(bounded.text);
  } catch {
    return noStoreJson({ ok: false, error: "INVALID_JSON" }, 400);
  }

  // Honeypot anti-spam field
  if (isHoneypotSubmission(body)) {
    return noStoreJson({ ok: true });
  }

  const submission = parseContactSubmission(body);
  if (!submission) {
    return noStoreJson({ ok: false, error: "INVALID_CONTACT_SUBMISSION" }, 400);
  }

  const rawWebhookUrl = (process.env.CRM_WEBHOOK_URL ?? "").trim();
  const webhookSecret = (process.env.CRM_WEBHOOK_SECRET ?? "").trim();

  if (!rawWebhookUrl) {
    return noStoreJson({ ok: false, error: "CONTACT_NOT_CONFIGURED" }, 503);
  }

  const safeWebhookUrl = validateCrmWebhookUrl(rawWebhookUrl);
  if (!safeWebhookUrl) {
    return noStoreJson({ ok: false, error: "CONTACT_CONFIG_INVALID" }, 503);
  }

  try {
    const response = await fetch(safeWebhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(webhookSecret ? { "X-ASII-Webhook-Secret": webhookSecret } : {}),
      },
      body: JSON.stringify({
        source: "ASII website",
        submittedAt: new Date().toISOString(),
        ...submission,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      return noStoreJson({ ok: false, error: "UPSTREAM_DELIVERY_FAILED" }, 502);
    }

    return noStoreJson({ ok: true });
  } catch {
    return noStoreJson({ ok: false, error: "UPSTREAM_UNAVAILABLE" }, 502);
  }
}
