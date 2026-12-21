import { afterEach, describe, expect, it } from "vitest";
import {
  assertNoProductionCredentials,
  isCanonicalUuid,
  isValidCaseId,
  loadSyntheticBackendConfig,
  parseAllowedTenantIds,
  validateLoopbackBackendUrl,
} from "@/lib/demo/synthetic-proxy-config";
import {
  resolveAllowlistedRoute,
  sanitizeClientBody,
} from "@/lib/demo/synthetic-proxy-routes";
import {
  getTrustedProxyHops,
  resolveClientIpKey,
  SlidingWindowRateLimiter,
} from "@/lib/demo/rate-limiter";
import {
  buildClearCookieHeader,
  buildSetCookieHeader,
  createSyntheticSession,
  resolveAuthoritativeHost,
  sessionRevocationStore,
  signSessionCookie,
  validateCsrfRequest,
  validateSameOriginHeaders,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";

const VALID_TENANT_UUID = "00000000-0000-4000-8000-000000000001";

afterEach(() => {
  sessionRevocationStore.clear();
});

describe("synthetic proxy configuration, tenant UUIDs, SSRF, proxy-trust, and rate limiting", () => {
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

  it("enforces strict canonical 36-character UUID tenants and rejects 48-character demo IDs", () => {
    expect(isCanonicalUuid(VALID_TENANT_UUID)).toBe(true);
    expect(isCanonicalUuid(`demo-tenant-${VALID_TENANT_UUID}`)).toBe(false);
    expect(isCanonicalUuid("not-a-uuid")).toBe(false);

    expect(
      parseAllowedTenantIds({
        ASII_SYNTHETIC_ALLOWED_TENANT_IDS: VALID_TENANT_UUID.toUpperCase(),
      }),
    ).toEqual([VALID_TENANT_UUID]);

    expect(() =>
      parseAllowedTenantIds({
        ASII_SYNTHETIC_ALLOWED_TENANT_IDS: `demo-tenant-${VALID_TENANT_UUID}`,
      }),
    ).toThrow();
    expect(() => parseAllowedTenantIds({})).toThrow();
    expect(() =>
      createSyntheticSession("analyst", `demo-tenant-${VALID_TENANT_UUID}`),
    ).toThrow();
  });

  it("fails closed when production DB, live provider, or backend JWT signing secrets are present", () => {
    expect(() =>
      assertNoProductionCredentials({
        DATABASE_URL: "sqlite:///./synthetic_demo.db",
      }),
    ).not.toThrow();
    expect(() =>
      assertNoProductionCredentials({
        DATABASE_URL: "postgresql://db.supabase.example:5432/postgres",
      }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({
        DATABASE_URL: "https://asii-backend.onrender.com",
      }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({
        DATABASE_URL: "sqlite://db.onrender.com/local.db",
      }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({
        DATABASE_URL: "not-a-valid-database-uri",
      }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({ GROQ_API_KEY: "test-value" }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({ JWT_SECRET_KEY: "test-value" }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({
        ASII_SYNTHETIC_JWT_SECRET: "test-value",
      }),
    ).toThrow();
    expect(() =>
      assertNoProductionCredentials({ INTERNAL_SERVICE_TOKEN: "test-value" }),
    ).toThrow();
    expect(() =>
      loadSyntheticBackendConfig({ ASII_DEMO_MODE: "mock" }),
    ).toThrow();
  });

  it("loads backend-issued token configs without any JWT signing secret", () => {
    const preissued = loadSyntheticBackendConfig({
      ASII_DEMO_MODE: "synthetic_api",
      ASII_SYNTHETIC_API_BASE_URL: "http://127.0.0.1:18081",
      ASII_SYNTHETIC_SESSION_SECRET: "synthetic-session-secret-at-least-32-ch",
      ASII_SYNTHETIC_REVIEWER_PASSCODE: "synthetic-passcode-01",
      ASII_SYNTHETIC_ALLOWED_TENANT_IDS: VALID_TENANT_UUID,
      ASII_SYNTHETIC_AUTH_MODE: "preissued_backend_token",
      ASII_SYNTHETIC_ANALYST_TOKEN: "backend-issued-analyst-token",
      ASII_SYNTHETIC_REVIEWER_TOKEN: "backend-issued-reviewer-token",
    });
    expect(preissued.authMode).toBe("preissued_backend_token");
    expect(preissued.allowedTenantIds).toEqual([VALID_TENANT_UUID]);

    const exchange = loadSyntheticBackendConfig({
      ASII_DEMO_MODE: "synthetic_api",
      ASII_SYNTHETIC_API_BASE_URL: "http://127.0.0.1:18081",
      ASII_SYNTHETIC_SESSION_SECRET: "synthetic-session-secret-at-least-32-ch",
      ASII_SYNTHETIC_REVIEWER_PASSCODE: "synthetic-passcode-01",
      ASII_SYNTHETIC_ALLOWED_TENANT_IDS: VALID_TENANT_UUID,
      ASII_SYNTHETIC_AUTH_MODE: "backend_token_exchange",
      ASII_SYNTHETIC_ANALYST_USERNAME: "synthetic-analyst",
      ASII_SYNTHETIC_ANALYST_PASSWORD: "synthetic-analyst-password-01",
    });
    expect(exchange.authMode).toBe("backend_token_exchange");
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

  it("ignores X-Forwarded-* headers unless ASII_TRUST_PROXY=true", () => {
    const spoofedReq = new Request("http://127.0.0.1:3000/api/demo/cases", {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "203.0.113.10",
        origin: "https://evil.example",
      },
    });
    expect(resolveAuthoritativeHost(spoofedReq, {})).toBe("127.0.0.1:3000");
    expect(resolveClientIpKey(spoofedReq, {})).toBe("ip:direct");
    expect(resolveClientIpKey(spoofedReq, { ASII_TRUST_PROXY: "true" })).toBe(
      "ip:203.0.113.10",
    );
    expect(
      resolveAuthoritativeHost(spoofedReq, { ASII_TRUST_PROXY: "true" }),
    ).toBe("evil.example");
    expect(buildSetCookieHeader("tok", spoofedReq, {})).not.toContain("Secure");
    expect(
      buildSetCookieHeader("tok", spoofedReq, { ASII_TRUST_PROXY: "true" }),
    ).toContain("Secure");
    expect(buildClearCookieHeader(spoofedReq, {})).toContain("Max-Age=0");
  });

  it("AUD-03: parses rightmost trusted proxy hop in X-Forwarded-For and rejects spoofed or malformed chains", () => {
    expect(getTrustedProxyHops({})).toBe(0);
    expect(getTrustedProxyHops({ ASII_TRUST_PROXY: "true" })).toBe(1);
    expect(
      getTrustedProxyHops({
        ASII_TRUST_PROXY: "true",
        ASII_TRUSTED_PROXY_HOPS: "2",
      }),
    ).toBe(2);
    expect(
      getTrustedProxyHops({
        ASII_TRUST_PROXY: "true",
        ASII_TRUSTED_PROXY_HOPS: "0",
      }),
    ).toBe(0);
    expect(
      getTrustedProxyHops({
        ASII_TRUST_PROXY: "true",
        ASII_TRUSTED_PROXY_HOPS: "99",
      }),
    ).toBe(0);
    expect(
      getTrustedProxyHops({
        ASII_TRUST_PROXY: "true",
        ASII_TRUSTED_PROXY_HOPS: "invalid",
      }),
    ).toBe(0);

    // Spoofed leftmost IP cannot override the rightmost proxy-appended IP
    const spoofedChain = new Request("http://127.0.0.1:3000/api/contact", {
      method: "POST",
      headers: {
        "x-forwarded-for": "198.51.100.1, 203.0.113.42",
      },
    });
    expect(resolveClientIpKey(spoofedChain, { ASII_TRUST_PROXY: "true" })).toBe(
      "ip:203.0.113.42",
    );

    // Multi-hop (e.g. CDN + edge proxy, hops=2) picks the client before the 2nd proxy
    const multiHop = new Request("http://127.0.0.1:3000/api/contact", {
      method: "POST",
      headers: {
        "x-forwarded-for": "198.51.100.9, 203.0.113.42, 10.0.0.5",
      },
    });
    expect(
      resolveClientIpKey(multiHop, {
        ASII_TRUST_PROXY: "true",
        ASII_TRUSTED_PROXY_HOPS: "2",
      }),
    ).toBe("ip:203.0.113.42");

    // IPv6 support
    const ipv6Req = new Request("http://127.0.0.1:3000/api/contact", {
      method: "POST",
      headers: {
        "x-forwarded-for": "1.2.3.4, [2001:db8::1]",
      },
    });
    expect(resolveClientIpKey(ipv6Req, { ASII_TRUST_PROXY: "true" })).toBe(
      "ip:2001:db8::1",
    );

    // Malformed trusted hop fails closed to ip:direct without trusting leftmost or x-real-ip
    const malformedReq = new Request("http://127.0.0.1:3000/api/contact", {
      method: "POST",
      headers: {
        "x-forwarded-for": "203.0.113.10, not-an-ip",
        "x-real-ip": "198.51.100.5",
      },
    });
    expect(resolveClientIpKey(malformedReq, { ASII_TRUST_PROXY: "true" })).toBe(
      "ip:direct",
    );
  });

  it("bounds SlidingWindowRateLimiter memory with maxKeys, TTL pruning, and LRU eviction", () => {
    const limiter = new SlidingWindowRateLimiter(3, 60_000, 3);
    const t0 = 1_000_000;
    limiter.recordFailure("k1", t0);
    limiter.recordFailure("k2", t0 + 10);
    limiter.recordFailure("k3", t0 + 20);
    expect(limiter.size).toBe(3);

    // Touch k1 via check so k2 becomes least-recently-used
    expect(limiter.check("k1", t0 + 30).allowed).toBe(true);
    limiter.recordFailure("k4", t0 + 40);
    expect(limiter.size).toBe(3);

    // Expired entries are pruned once past windowMs
    expect(limiter.pruneExpired(t0 + 120_000)).toBe(3);
    expect(limiter.size).toBe(0);
  });

  it("signs, verifies, revokes sessions, and rejects tampered/expired/cross-origin requests", () => {
    const sessionSecret = "test-session-secret-with-at-least-32-chars!!";
    const session = createSyntheticSession("analyst", VALID_TENANT_UUID);
    const cookie = signSessionCookie(session, sessionSecret);

    expect(verifySessionCookie(cookie, sessionSecret)?.sid).toBe(session.sid);
    expect(verifySessionCookie(`${cookie}x`, sessionSecret)).toBeNull();

    sessionRevocationStore.revoke(session.sid, session.exp);
    expect(verifySessionCookie(cookie, sessionSecret)).toBeNull();

    const fresh = createSyntheticSession("reviewer", VALID_TENANT_UUID);
    expect(fresh.sid).not.toBe(session.sid);
    expect(fresh.csrfToken).not.toBe(session.csrfToken);

    const expired = { ...fresh, exp: Math.floor(Date.now() / 1000) - 10 };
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
        "x-asii-csrf": fresh.csrfToken,
      },
    });
    expect(validateSameOriginHeaders(goodReq, {}).ok).toBe(true);
    expect(validateCsrfRequest(goodReq, fresh, {}).ok).toBe(true);

    const crossOriginReq = new Request("http://127.0.0.1:3000/api/demo/cases", {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        "x-asii-csrf": fresh.csrfToken,
      },
    });
    expect(validateSameOriginHeaders(crossOriginReq, {}).ok).toBe(false);
    expect(validateCsrfRequest(crossOriginReq, fresh, {}).ok).toBe(false);
  });
});
