import { describe, expect, it } from "vitest";
import {
  assertNoProductionCredentials,
  isValidCaseId,
  loadSyntheticBackendConfig,
  validateLoopbackBackendUrl,
} from "@/lib/demo/synthetic-proxy-config";
import {
  resolveAllowlistedRoute,
  sanitizeClientBody,
} from "@/lib/demo/synthetic-proxy-routes";
import { SlidingWindowRateLimiter } from "@/lib/demo/rate-limiter";
import {
  buildSetCookieHeader,
  createSyntheticSession,
  mintShortLivedUpstreamJwt,
  resolveAuthoritativeHost,
  signSessionCookie,
  validateCsrfRequest,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";

describe("synthetic proxy configuration, SSRF, proxy-trust, and rate limiting", () => {
  it("allows only unprivileged loopback HTTP origins", () => {
    expect(validateLoopbackBackendUrl("http://127.0.0.1:18081")).toBe(
      "http://127.0.0.1:18081",
    );
    expect(validateLoopbackBackendUrl("http://localhost:8000")).toBe(
      "http://localhost:8000",
    );
    expect(() =>
      validateLoopbackBackendUrl("https://asii-backend.onrender.com"),
    ).toThrow();
    expect(() =>
      validateLoopbackBackendUrl("http://169.254.169.254:80"),
    ).toThrow();
    expect(() =>
      validateLoopbackBackendUrl("http://127.0.0.1:8000/cases"),
    ).toThrow();
    expect(() =>
      validateLoopbackBackendUrl("http://user:pass@127.0.0.1:8000"),
    ).toThrow();
  });

  it("fails closed when production DB or live provider credentials are present", () => {
    expect(() =>
      assertNoProductionCredentials({
        DATABASE_URL: "postgresql://user:pass@db.supabase.co:5432/postgres",
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      assertNoProductionCredentials({ GROQ_API_KEY: "test-value" }),
    ).toThrow(/GROQ_API_KEY/);
    expect(() =>
      loadSyntheticBackendConfig({ ASII_DEMO_MODE: "mock" }),
    ).toThrow(/disabled/);
  });

  it("allowlists strictly the 9 synthetic_demo.py endpoints and blocks traversal", () => {
    expect(resolveAllowlistedRoute("GET", ["me"])?.upstreamPath).toBe(
      "/auth/me",
    );
    expect(resolveAllowlistedRoute("GET", ["cases"])?.upstreamPath).toBe(
      "/cases/",
    );
    expect(resolveAllowlistedRoute("POST", ["cases"])?.upstreamPath).toBe(
      "/cases/",
    );
    expect(
      resolveAllowlistedRoute("GET", ["cases", "case-123"])?.upstreamPath,
    ).toBe("/cases/case-123");
    expect(
      resolveAllowlistedRoute("POST", ["cases", "case-123", "review"])
        ?.upstreamPath,
    ).toBe("/cases/case-123/review");
    expect(
      resolveAllowlistedRoute("POST", ["cases", "case-123", "reopen"])
        ?.upstreamPath,
    ).toBe("/cases/case-123/reopen");
    expect(resolveAllowlistedRoute("POST", ["evidence"])?.upstreamPath).toBe(
      "/evidence/",
    );
    expect(
      resolveAllowlistedRoute("GET", ["evidence", "case-123"])?.upstreamPath,
    ).toBe("/evidence/case/case-123");
    expect(
      resolveAllowlistedRoute("GET", ["timeline", "case-123"])?.upstreamPath,
    ).toBe("/timeline/case/case-123");
    expect(
      resolveAllowlistedRoute("POST", ["reports", "case-123", "generate"]),
    ).toEqual({
      upstreamPath: "/reports/case/case-123/generate",
      isReportGenerate: true,
      caseId: "case-123",
    });

    expect(resolveAllowlistedRoute("GET", ["admin"])).toBeNull();
    expect(resolveAllowlistedRoute("GET", ["cases", "..", "admin"])).toBeNull();
    expect(resolveAllowlistedRoute("POST", ["me"])).toBeNull();
    expect(isValidCaseId("../secret")).toBe(false);
  });

  it("strips spoofable privilege fields from forwarded JSON payloads", () => {
    expect(
      sanitizeClientBody({
        title: "Case 1",
        actor: "spoofed-admin",
        actor_role: "admin",
        role: "reviewer",
        tenant_id: "other-tenant",
      }),
    ).toEqual({ title: "Case 1" });
  });

  it("ignores X-Forwarded-Host and X-Forwarded-Proto unless ASII_TRUST_PROXY=true", () => {
    const spoofedReq = new Request("http://127.0.0.1:3000/api/demo/cases", {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
        origin: "https://evil.example",
      },
    });
    expect(resolveAuthoritativeHost(spoofedReq, {})).toBe("127.0.0.1:3000");
    expect(
      resolveAuthoritativeHost(spoofedReq, { ASII_TRUST_PROXY: "true" }),
    ).toBe("evil.example");
    expect(buildSetCookieHeader("tok", spoofedReq, {})).not.toContain("Secure");
    expect(
      buildSetCookieHeader("tok", spoofedReq, { ASII_TRUST_PROXY: "true" }),
    ).toContain("Secure");
  });

  it("rotates sid on privilege transition and rate-limits failed reviewer passcodes", () => {
    const s1 = createSyntheticSession("analyst");
    const s2 = createSyntheticSession("reviewer", s1.tenantId);
    expect(s2.tenantId).toBe(s1.tenantId);
    expect(s2.sid).not.toBe(s1.sid);
    expect(s2.csrfToken).not.toBe(s1.csrfToken);

    const limiter = new SlidingWindowRateLimiter(3, 60_000);
    const key = "reviewer:t1";
    const t0 = 1_000_000;
    expect(limiter.check(key, t0).allowed).toBe(true);
    limiter.recordFailure(key, t0 + 10);
    limiter.recordFailure(key, t0 + 20);
    limiter.recordFailure(key, t0 + 30);
    const blocked = limiter.check(key, t0 + 40);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    limiter.reset(key);
    expect(limiter.check(key, t0 + 50).allowed).toBe(true);
  });

  it("signs, verifies, and rejects tampered/expired sessions, CSRF mismatches, and mints 60s JWTs", () => {
    const sessionSecret = "test-session-secret-with-at-least-32-chars!!";
    const jwtSecret = "test-jwt-secret-with-at-least-32-chars-ok!!";
    const session = createSyntheticSession("analyst");
    const cookie = signSessionCookie(session, sessionSecret);

    expect(verifySessionCookie(cookie, sessionSecret)?.sid).toBe(session.sid);
    expect(verifySessionCookie(`${cookie}x`, sessionSecret)).toBeNull();

    const expired = { ...session, exp: Math.floor(Date.now() / 1000) - 10 };
    expect(
      verifySessionCookie(
        signSessionCookie(expired, sessionSecret),
        sessionSecret,
      ),
    ).toBeNull();

    const goodReq = new Request("http://127.0.0.1:3000/api/demo/cases", {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "same-origin",
        "x-asii-csrf": session.csrfToken,
      },
    });
    expect(validateCsrfRequest(goodReq, session, {}).ok).toBe(true);

    const spoofedProxyReq = new Request(
      "http://127.0.0.1:3000/api/demo/cases",
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          "x-forwarded-host": "evil.example",
          origin: "https://evil.example",
          "x-asii-csrf": session.csrfToken,
        },
      },
    );
    expect(validateCsrfRequest(spoofedProxyReq, session, {}).ok).toBe(false);

    const jwt = mintShortLivedUpstreamJwt(session, jwtSecret);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    const decoded = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    expect(decoded.role).toBe("analyst");
    expect(decoded.tenant_id).toBe(session.tenantId);
    expect(decoded.exp - decoded.iat).toBe(60);
  });
});
