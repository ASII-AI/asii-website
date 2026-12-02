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
import {
  createSyntheticSession,
  mintShortLivedUpstreamJwt,
  signSessionCookie,
  validateCsrfRequest,
  verifySessionCookie,
} from "@/lib/demo/synthetic-session";

describe("synthetic proxy configuration and SSRF protection", () => {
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

  it("signs, verifies, and rejects tampered sessions, CSRF mismatches, and mints 60s JWTs", () => {
    const sessionSecret = "test-session-secret-with-at-least-32-chars!!";
    const jwtSecret = "test-jwt-secret-with-at-least-32-chars-ok!!";
    const session = createSyntheticSession("analyst");
    const cookie = signSessionCookie(session, sessionSecret);

    expect(verifySessionCookie(cookie, sessionSecret)?.sid).toBe(session.sid);
    expect(verifySessionCookie(`${cookie}x`, sessionSecret)).toBeNull();

    const goodReq = new Request("http://127.0.0.1:3000/api/demo/cases", {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "same-origin",
        "x-asii-csrf": session.csrfToken,
      },
    });
    expect(validateCsrfRequest(goodReq, session).ok).toBe(true);

    const badOriginReq = new Request("http://127.0.0.1:3000/api/demo/cases", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "x-asii-csrf": session.csrfToken,
      },
    });
    expect(validateCsrfRequest(badOriginReq, session).ok).toBe(false);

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
