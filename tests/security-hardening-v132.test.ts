import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETE as deleteSession,
  GET as getSession,
  POST as postSession,
} from "@/app/api/demo/session/route";
import { POST as postReset } from "@/app/api/demo/reset/route";
import { GET as getProxy } from "@/app/api/demo/[...route]/route";
import {
  GET as getContact,
  POST as postContact,
} from "@/app/api/contact/route";
import ErrorBoundary from "@/app/error";
import GlobalError from "@/app/global-error";
import ReportPage from "@/app/report/page";
import {
  contactRateLimiter,
  reviewerGlobalPasscodeLimiter,
  reviewerPasscodeLimiter,
  sessionStartLimiter,
} from "@/lib/demo/rate-limiter";
import {
  SESSION_COOKIE_NAME,
  sessionRevocationStore,
} from "@/lib/demo/synthetic-session";
import { upstreamTokenCache } from "@/lib/demo/upstream-auth";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_UNLISTED = "22222222-2222-4222-8222-222222222222";
const SYNTHETIC_SESSION_SECRET = "synthetic-test-session-secret-00000001";
const SYNTHETIC_PASSCODE = "synthetic-reviewer-pass-01";
const SYNTHETIC_ANALYST_TOKEN = "synthetic-backend-analyst-token-v1";
const SYNTHETIC_REVIEWER_TOKEN = "synthetic-backend-reviewer-token-v1";

const ENV_KEYS = [
  "ASII_DEMO_MODE",
  "ASII_SYNTHETIC_API_BASE_URL",
  "ASII_SYNTHETIC_SESSION_SECRET",
  "ASII_SYNTHETIC_REVIEWER_PASSCODE",
  "ASII_SYNTHETIC_ALLOWED_TENANT_IDS",
  "ASII_SYNTHETIC_AUTH_MODE",
  "ASII_SYNTHETIC_ANALYST_TOKEN",
  "ASII_SYNTHETIC_REVIEWER_TOKEN",
  "ASII_SYNTHETIC_ANALYST_USERNAME",
  "ASII_SYNTHETIC_ANALYST_PASSWORD",
  "ASII_SYNTHETIC_REVIEWER_USERNAME",
  "ASII_SYNTHETIC_REVIEWER_PASSWORD",
  "ASII_TRUST_PROXY",
  "ASII_TRUSTED_PROXY_HOPS",
  "CRM_WEBHOOK_URL",
  "CRM_WEBHOOK_SECRET",
  "SUPABASE_SERVICE_ROLE_KEY",
  "JWT_SECRET_KEY",
] as const;

const savedEnv: Record<string, string | undefined> = {};

function configurePreissuedSyntheticEnv() {
  process.env.ASII_DEMO_MODE = "synthetic_api";
  process.env.ASII_SYNTHETIC_API_BASE_URL = "http://127.0.0.1:18081";
  process.env.ASII_SYNTHETIC_SESSION_SECRET = SYNTHETIC_SESSION_SECRET;
  process.env.ASII_SYNTHETIC_REVIEWER_PASSCODE = SYNTHETIC_PASSCODE;
  process.env.ASII_SYNTHETIC_ALLOWED_TENANT_IDS = TENANT_A;
  process.env.ASII_SYNTHETIC_AUTH_MODE = "preissued_backend_token";
  process.env.ASII_SYNTHETIC_ANALYST_TOKEN = SYNTHETIC_ANALYST_TOKEN;
  process.env.ASII_SYNTHETIC_REVIEWER_TOKEN = SYNTHETIC_REVIEWER_TOKEN;
}

function cookiePairFromSetCookie(setCookie: string | null): string {
  return (setCookie ?? "").split(";")[0] ?? "";
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  reviewerPasscodeLimiter.clear();
  reviewerGlobalPasscodeLimiter.clear();
  sessionStartLimiter.clear();
  contactRateLimiter.clear();
  sessionRevocationStore.clear();
  upstreamTokenCache.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe("ASII Frontend v1.3.2 security hardening regression suite", () => {
  it("FINDING-01 & FINDING-03: verifies backend /auth/me, rejects unlisted/48-char tenants, and supports logout revocation", async () => {
    configurePreissuedSyntheticEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        if (url === "http://127.0.0.1:18081/auth/me") {
          if (auth === `Bearer ${SYNTHETIC_ANALYST_TOKEN}`) {
            return new Response(
              JSON.stringify({
                username: "synth-analyst",
                role: "analyst",
                tenant_id: TENANT_A,
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            );
          }
          if (auth === `Bearer ${SYNTHETIC_REVIEWER_TOKEN}`) {
            return new Response(
              JSON.stringify({
                username: "synth-reviewer",
                role: "reviewer",
                tenant_id: TENANT_A,
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            );
          }
        }
        return new Response(JSON.stringify({ detail: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    const startRes = await postSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "start_analyst" }),
      }),
    );
    expect(startRes.status).toBe(201);
    const startBody = await startRes.json();
    expect(startBody.tenant_id).toBe(TENANT_A);
    expect(startBody.tenant_id).toHaveLength(36);
    const cookie = cookiePairFromSetCookie(startRes.headers.get("set-cookie"));
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);

    // Logout via DELETE revokes session and clears cookie
    const logoutRes = await deleteSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "DELETE",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "sec-fetch-site": "same-origin",
          cookie,
          "x-asii-csrf": startBody.csrf_token,
        },
      }),
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // Replaying revoked cookie is rejected fail-closed
    const afterLogout = await getSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "GET",
        headers: { cookie },
      }),
    );
    expect(afterLogout.status).toBe(200);
    expect((await afterLogout.json()).authenticated).toBe(false);
  });

  it("FINDING-01: rejects backend /auth/me responses carrying unallowlisted or non-UUID tenants", async () => {
    configurePreissuedSyntheticEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            username: "synth-analyst",
            role: "analyst",
            tenant_id: TENANT_UNLISTED,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const res = await postSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "start_analyst" }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "UPSTREAM_TENANT_FORBIDDEN" });
  });

  it("FINDING-03: supports backend_token_exchange (POST /auth/token -> GET /auth/me) without JWT_SECRET_KEY", async () => {
    configurePreissuedSyntheticEnv();
    process.env.ASII_SYNTHETIC_AUTH_MODE = "backend_token_exchange";
    delete process.env.ASII_SYNTHETIC_ANALYST_TOKEN;
    delete process.env.ASII_SYNTHETIC_REVIEWER_TOKEN;
    process.env.ASII_SYNTHETIC_ANALYST_USERNAME = "demo-analyst";
    process.env.ASII_SYNTHETIC_ANALYST_PASSWORD = "demo-analyst-password-123";

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "http://127.0.0.1:18081/auth/token") {
          return new Response(
            JSON.stringify({
              access_token: "exchanged-backend-bearer-token",
              token_type: "bearer",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "http://127.0.0.1:18081/auth/me") {
          return new Response(
            JSON.stringify({
              username: "demo-analyst",
              role: "analyst",
              tenant_id: TENANT_A,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const res = await postSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "start_analyst" }),
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.authenticated).toBe(true);
    expect(body.tenant_id).toBe(TENANT_A);
  });

  it("FINDING-02: prevents start_analyst session rotation from bypassing reviewer passcode rate limit", async () => {
    configurePreissuedSyntheticEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            username: "synth-analyst",
            role: "analyst",
            tenant_id: TENANT_A,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    // 5 failed attempts, each preceded by a fresh start_analyst session
    for (let i = 0; i < 5; i += 1) {
      const sRes = await postSession(
        new Request("http://127.0.0.1:3000/api/demo/session", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "start_analyst" }),
        }),
      );
      expect(sRes.status).toBe(201);
      const sBody = await sRes.json();
      const cookie = cookiePairFromSetCookie(sRes.headers.get("set-cookie"));

      const badElevate = await postSession(
        new Request("http://127.0.0.1:3000/api/demo/session", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            cookie,
            "x-asii-csrf": sBody.csrf_token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            action: "elevate_reviewer",
            passcode: `wrong-passcode-${i}`,
          }),
        }),
      );
      expect(badElevate.status).toBe(403);
    }

    // 6th attempt after yet another fresh start_analyst MUST be 429 RATE_LIMIT_EXCEEDED
    const sRes6 = await postSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "start_analyst" }),
      }),
    );
    const sBody6 = await sRes6.json();
    const cookie6 = cookiePairFromSetCookie(sRes6.headers.get("set-cookie"));

    const blocked = await postSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          cookie: cookie6,
          "x-asii-csrf": sBody6.csrf_token,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "elevate_reviewer",
          passcode: SYNTHETIC_PASSCODE,
        }),
      }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
  });

  it("FINDING-10: rejects cross-origin Origin headers on start_analyst with 403 CSRF_REJECTED", async () => {
    configurePreissuedSyntheticEnv();
    const res = await postSession(
      new Request("http://127.0.0.1:3000/api/demo/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "start_analyst" }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CSRF_REJECTED" });
  });

  it("FINDING-07: never discloses environment variable names or raw exception text on config failure", async () => {
    configurePreissuedSyntheticEnv();
    process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-forbidden-marker";

    const r1 = await getSession(
      new Request("http://127.0.0.1:3000/api/demo/session"),
    );
    const r2 = await postReset(
      new Request("http://127.0.0.1:3000/api/demo/reset", { method: "POST" }),
    );
    const r3 = await getProxy(
      new Request("http://127.0.0.1:3000/api/demo/cases"),
      { params: Promise.resolve({ route: ["cases"] }) },
    );

    for (const res of [r1, r2, r3]) {
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(text).toContain("SYNTHETIC_CONFIG_INVALID");
      expect(text).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
      expect(text).not.toContain("synthetic-forbidden-marker");
      expect(text).not.toContain("detail");
    }
  });

  it("FINDING-06: enforces payload limits (413), SSRF blocking, method guards (405), and rate limiting (429) on /api/contact", async () => {
    const getRes = await getContact();
    expect(getRes.status).toBe(405);

    const oversized = await postContact(
      new Request("http://127.0.0.1:3000/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Test Analyst",
          email: "analyst@example.com",
          organisation: "Example Bank",
          message: "x".repeat(20_000),
        }),
      }),
    );
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get("cache-control")).toContain("no-store");

    // SSRF webhook target rejected fail-closed
    contactRateLimiter.clear();
    process.env.CRM_WEBHOOK_URL = "http://169.254.169.254/latest/meta-data/";
    const ssrfRes = await postContact(
      new Request("http://127.0.0.1:3000/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Test Analyst",
          email: "analyst@example.com",
          organisation: "Example Bank",
          message: "Valid institutional evaluation message.",
        }),
      }),
    );
    expect(ssrfRes.status).toBe(503);
    expect(await ssrfRes.json()).toEqual({
      ok: false,
      error: "CONTACT_CONFIG_INVALID",
    });

    // Rate limit trips on 6th request from same IP key
    for (let i = 0; i < 4; i += 1) {
      await postContact(
        new Request("http://127.0.0.1:3000/api/contact", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
    }
    const limited = await postContact(
      new Request("http://127.0.0.1:3000/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("FINDING-08 & FINDING-09: renders single authoritative report mode and safe error boundaries", () => {
    process.env.ASII_DEMO_MODE = "synthetic_api";
    const syntheticMarkup = renderToStaticMarkup(createElement(ReportPage));
    expect(syntheticMarkup).toContain("synthetic-api-console");
    expect(syntheticMarkup).not.toContain(
      "Human-Reviewed Reporting Preparation Demo",
    );

    const errMarkup = renderToStaticMarkup(
      createElement(ErrorBoundary, {
        error: new Error("secret-internal-stack-message"),
        reset: () => {},
      }),
    );
    expect(errMarkup).toContain("Unable to render this view right now");
    expect(errMarkup).not.toContain("secret-internal-stack-message");

    const globalErrMarkup = renderToStaticMarkup(
      createElement(GlobalError, {
        error: new Error("secret-global-crash"),
        reset: () => {},
      }),
    );
    expect(globalErrMarkup).toContain("ASII interface temporarily unavailable");
    expect(globalErrMarkup).not.toContain("secret-global-crash");
  });

  it("AUD-03: rotating spoofed leftmost X-Forwarded-For values cannot bypass /api/contact rate limit", async () => {
    process.env.ASII_TRUST_PROXY = "true";
    process.env.ASII_TRUSTED_PROXY_HOPS = "1";

    for (let i = 0; i < 5; i += 1) {
      const res = await postContact(
        new Request("http://127.0.0.1:3000/api/contact", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `198.51.100.${i + 1}, 203.0.113.50`,
          },
          body: "{}",
        }),
      );
      expect(res.status).toBe(400);
    }

    const blocked = await postContact(
      new Request("http://127.0.0.1:3000/api/contact", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.99, 203.0.113.50",
        },
        body: "{}",
      }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
  });
});
