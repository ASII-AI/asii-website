import { describe, expect, it } from "vitest";
import {
  DELETE as deleteSession,
  POST as postSession,
} from "@/app/api/demo/session/route";
import { POST as postReset } from "@/app/api/demo/reset/route";
import {
  GET as getProxy,
  POST as postProxy,
} from "@/app/api/demo/[...route]/route";
import {
  reviewerGlobalPasscodeLimiter,
  reviewerPasscodeLimiter,
  sessionStartLimiter,
} from "@/lib/demo/rate-limiter";
import { sessionRevocationStore } from "@/lib/demo/synthetic-session";
import { upstreamTokenCache } from "@/lib/demo/upstream-auth";

const E2E_ENABLED = process.env.ASII_E2E_PG16_ENABLED === "1";

function cookiePair(setCookie: string | null): string {
  return (setCookie ?? "").split(";")[0] ?? "";
}

describe.skipIf(!E2E_ENABLED)(
  "Isolated PostgreSQL 16 + FORCE RLS frontend-to-backend integration",
  () => {
    it("executes full analyst -> reset -> reviewer -> review -> report -> logout lifecycle and enforces tenant isolation", async () => {
      reviewerPasscodeLimiter.clear();
      reviewerGlobalPasscodeLimiter.clear();
      sessionStartLimiter.clear();
      sessionRevocationStore.clear();
      upstreamTokenCache.clear();

      const expectedTenant = (
        process.env.ASII_SYNTHETIC_ALLOWED_TENANT_IDS ?? ""
      )
        .split(",")[0]
        ?.trim()
        .toLowerCase();
      const passcode = process.env.ASII_SYNTHETIC_REVIEWER_PASSCODE ?? "";
      const tenantBToken = process.env.ASII_E2E_TENANT_B_TOKEN ?? "";
      const baseUrl = process.env.ASII_SYNTHETIC_API_BASE_URL ?? "";

      // 1. Start analyst session (verifies /auth/me against PG16 backend)
      const s1 = await postSession(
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
      expect(s1.status).toBe(201);
      const s1Body = await s1.json();
      expect(s1Body.tenant_id).toBe(expectedTenant);
      expect(s1Body.tenant_id).toHaveLength(36);
      const analystCookie = cookiePair(s1.headers.get("set-cookie"));

      // 2. Reset creates Case + Evidence under PG16 VARCHAR(36) + FK + FORCE RLS
      const resetRes = await postReset(
        new Request("http://127.0.0.1:3000/api/demo/reset", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            "sec-fetch-site": "same-origin",
            cookie: analystCookie,
            "x-asii-csrf": s1Body.csrf_token,
          },
        }),
      );
      expect(resetRes.status).toBe(201);
      const resetBody = await resetRes.json();
      const caseId = resetBody.case.id as string;
      expect(resetBody.case.tenant_id).toBe(expectedTenant);

      // 3. Cross-tenant isolation check on PG16 FORCE RLS: Tenant B cannot see Tenant A's case
      const crossRes = await fetch(`${baseUrl}/cases/${caseId}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${tenantBToken}` },
      });
      expect(crossRes.status).toBe(404);

      // 4. Analyst can read evidence & timeline through proxy
      const evRes = await getProxy(
        new Request(`http://127.0.0.1:3000/api/demo/evidence/${caseId}`, {
          method: "GET",
          headers: { cookie: analystCookie },
        }),
        { params: Promise.resolve({ route: ["evidence", caseId] }) },
      );
      expect(evRes.status).toBe(200);
      expect((await evRes.json()).length).toBeGreaterThanOrEqual(1);

      const tlRes = await getProxy(
        new Request(`http://127.0.0.1:3000/api/demo/timeline/${caseId}`, {
          method: "GET",
          headers: { cookie: analystCookie },
        }),
        { params: Promise.resolve({ route: ["timeline", caseId] }) },
      );
      expect(tlRes.status).toBe(200);
      expect((await tlRes.json()).length).toBeGreaterThanOrEqual(2);

      // 5. Analyst cannot submit MLRO review (403 Insufficient role)
      const forbiddenReview = await postProxy(
        new Request(`http://127.0.0.1:3000/api/demo/cases/${caseId}/review`, {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            cookie: analystCookie,
            "x-asii-csrf": s1Body.csrf_token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            disposition: "CLOSED",
            rationale: "Analyst attempt must fail",
          }),
        }),
        { params: Promise.resolve({ route: ["cases", caseId, "review"] }) },
      );
      expect(forbiddenReview.status).toBe(403);

      // 6. Elevate to reviewer
      const elevRes = await postSession(
        new Request("http://127.0.0.1:3000/api/demo/session", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            cookie: analystCookie,
            "x-asii-csrf": s1Body.csrf_token,
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "elevate_reviewer", passcode }),
        }),
      );
      expect(elevRes.status).toBe(200);
      const elevBody = await elevRes.json();
      const reviewerCookie = cookiePair(elevRes.headers.get("set-cookie"));

      // 7. Reviewer records MLRO disposition and generates structured JSON report
      const revRes = await postProxy(
        new Request(`http://127.0.0.1:3000/api/demo/cases/${caseId}/review`, {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            cookie: reviewerCookie,
            "x-asii-csrf": elevBody.csrf_token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            disposition: "CLOSED",
            rationale: "PG16 RLS MLRO verification passed.",
          }),
        }),
        { params: Promise.resolve({ route: ["cases", caseId, "review"] }) },
      );
      expect(revRes.status).toBe(200);
      expect((await revRes.json()).status).toBe("CLOSED");

      const repRes = await postProxy(
        new Request(
          `http://127.0.0.1:3000/api/demo/reports/${caseId}/generate`,
          {
            method: "POST",
            headers: {
              host: "127.0.0.1:3000",
              origin: "http://127.0.0.1:3000",
              cookie: reviewerCookie,
              "x-asii-csrf": elevBody.csrf_token,
              "content-type": "application/json",
            },
            body: "{}",
          },
        ),
        { params: Promise.resolve({ route: ["reports", caseId, "generate"] }) },
      );
      expect(repRes.status).toBe(200);
      const repBody = await repRes.json();
      expect(repBody.provenance.tenant_id).toBe(expectedTenant);
      expect(repBody.provenance.genuine_backend_report).toBe(true);

      // 8. Logout revokes session; replay fails closed with 401
      const logoutRes = await deleteSession(
        new Request("http://127.0.0.1:3000/api/demo/session", {
          method: "DELETE",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            cookie: reviewerCookie,
            "x-asii-csrf": elevBody.csrf_token,
          },
        }),
      );
      expect(logoutRes.status).toBe(200);

      const replayRes = await getProxy(
        new Request(`http://127.0.0.1:3000/api/demo/cases/${caseId}`, {
          method: "GET",
          headers: { cookie: reviewerCookie },
        }),
        { params: Promise.resolve({ route: ["cases", caseId] }) },
      );
      expect(replayRes.status).toBe(401);
    });
  },
);
