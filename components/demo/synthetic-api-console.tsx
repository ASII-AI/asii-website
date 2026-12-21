"use client";

import { useState } from "react";

interface SessionState {
  authenticated: boolean;
  session_id?: string;
  tenant_id?: string;
  role?: "analyst" | "reviewer";
  csrf_token?: string;
}

interface BackendReportPayload {
  case?: { id: string; reference?: string; status: string };
  evidence?: Array<{ id: string; source: string; content: string }>;
  human_review?: { reviewer: string; disposition: string; rationale: string };
  provenance?: {
    mode: string;
    synthetic: boolean;
    genuine_backend_report: boolean;
    export_format: string;
    pdf_docx_generated: boolean;
    report_source: string;
    tenant_id: string;
    generated_by_role: string;
    generated_at_utc: string;
    disclaimer: string;
  };
}

interface ApiResult {
  ok: boolean;
  status: number;
  data: Record<string, unknown> | unknown[];
  errorCode?: string;
}

const CLIENT_FETCH_TIMEOUT_MS = 10_000;

export function SyntheticApiConsole() {
  const [session, setSession] = useState<SessionState>({
    authenticated: false,
  });
  const [caseId, setCaseId] = useState<string>("");
  const [caseStatus, setCaseStatus] = useState<string>("");
  const [evidenceCount, setEvidenceCount] = useState<number>(0);
  const [timelineCount, setTimelineCount] = useState<number>(0);
  const [passcode, setPasscode] = useState<string>("");
  const [rationale, setRationale] = useState<string>(
    "MLRO browser verification of synthetic corridor evidence lineage.",
  );
  const [reportData, setReportData] = useState<BackendReportPayload | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const isBusy = busyAction !== null;

  async function apiJson(
    path: string,
    method: "GET" | "POST" | "DELETE",
    body?: unknown,
    csrf?: string,
  ): Promise<ApiResult> {
    const headers: Record<string, string> = {};
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (csrf) {
      headers["X-ASII-CSRF"] = csrf;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLIENT_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(path, {
        method,
        headers,
        credentials: "same-origin",
        signal: controller.signal,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("application/json")) {
        return {
          ok: false,
          status: res.status,
          data: {},
          errorCode: "INVALID_RESPONSE_FORMAT",
        };
      }
      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch {
        return {
          ok: false,
          status: res.status,
          data: {},
          errorCode: "INVALID_RESPONSE_JSON",
        };
      }
      const normalized =
        parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown> | unknown[])
          : {};
      return {
        ok: res.ok,
        status: res.status,
        data: normalized,
      };
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "AbortError";
      return {
        ok: false,
        status: 0,
        data: {},
        errorCode: timedOut ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function extractErrorCode(res: ApiResult, fallback: string): string {
    if (res.errorCode) return res.errorCode;
    if (!Array.isArray(res.data)) {
      if (typeof res.data.error === "string" && res.data.error) {
        return res.data.error;
      }
      if (typeof res.data.detail === "string" && res.data.detail) {
        return res.data.detail;
      }
    }
    return fallback;
  }

  function clearLocalState() {
    setSession({ authenticated: false });
    setCaseId("");
    setCaseStatus("");
    setEvidenceCount(0);
    setTimelineCount(0);
    setPasscode("");
    setReportData(null);
  }

  async function startAnalystAndReset() {
    if (isBusy) return;
    setBusyAction("start");
    setErrorMsg("");
    try {
      const sRes = await apiJson("/api/demo/session", "POST", {
        action: "start_analyst",
      });
      if (sRes.status !== 201 || Array.isArray(sRes.data)) {
        setErrorMsg(extractErrorCode(sRes, "SESSION_START_FAILED"));
        return;
      }
      const nextSession = sRes.data as unknown as SessionState;
      setSession(nextSession);

      const resetRes = await apiJson(
        "/api/demo/reset",
        "POST",
        {},
        nextSession.csrf_token,
      );
      if (resetRes.status !== 201 || Array.isArray(resetRes.data)) {
        setErrorMsg(
          extractErrorCode(resetRes, "SYNTHETIC_BACKEND_UNAVAILABLE"),
        );
        return;
      }
      const createdCase = resetRes.data.case as
        { id?: string; status?: string } | undefined;
      const id = typeof createdCase?.id === "string" ? createdCase.id : "";
      if (!id) {
        setErrorMsg("INVALID_CASE_RESPONSE");
        return;
      }
      setCaseId(id);
      setCaseStatus(
        typeof createdCase?.status === "string" ? createdCase.status : "",
      );

      const [evRes, tlRes] = await Promise.all([
        apiJson(`/api/demo/evidence/${id}`, "GET"),
        apiJson(`/api/demo/timeline/${id}`, "GET"),
      ]);
      if (evRes.status === 200 && Array.isArray(evRes.data)) {
        setEvidenceCount(evRes.data.length);
      }
      if (tlRes.status === 200 && Array.isArray(tlRes.data)) {
        setTimelineCount(tlRes.data.length);
      }
      setReportData(null);
    } finally {
      setBusyAction(null);
    }
  }

  async function elevateReviewer() {
    if (isBusy) return;
    setBusyAction("elevate");
    setErrorMsg("");
    try {
      const res = await apiJson(
        "/api/demo/session",
        "POST",
        { action: "elevate_reviewer", passcode },
        session.csrf_token,
      );
      if (res.status !== 200 || Array.isArray(res.data)) {
        setErrorMsg(extractErrorCode(res, "REVIEWER_AUTHORIZATION_DENIED"));
        return;
      }
      setSession(res.data as unknown as SessionState);
      setPasscode("");
    } finally {
      setBusyAction(null);
    }
  }

  async function submitReviewAndGenerateReport() {
    if (isBusy || !caseId) return;
    setBusyAction("review");
    setErrorMsg("");
    try {
      const revRes = await apiJson(
        `/api/demo/cases/${caseId}/review`,
        "POST",
        { disposition: "CLOSED", rationale },
        session.csrf_token,
      );
      if (revRes.status !== 200 || Array.isArray(revRes.data)) {
        setErrorMsg(extractErrorCode(revRes, "REVIEW_FAILED"));
        return;
      }
      if (typeof revRes.data.status === "string") {
        setCaseStatus(revRes.data.status);
      }

      const repRes = await apiJson(
        `/api/demo/reports/${caseId}/generate`,
        "POST",
        {},
        session.csrf_token,
      );
      if (repRes.status !== 200 || Array.isArray(repRes.data)) {
        setErrorMsg(extractErrorCode(repRes, "REPORT_GENERATION_FAILED"));
        return;
      }
      setReportData(repRes.data as unknown as BackendReportPayload);

      const tlRes = await apiJson(`/api/demo/timeline/${caseId}`, "GET");
      if (tlRes.status === 200 && Array.isArray(tlRes.data)) {
        setTimelineCount(tlRes.data.length);
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function endSession() {
    if (isBusy || !session.authenticated) return;
    setBusyAction("logout");
    setErrorMsg("");
    try {
      const res = await apiJson(
        "/api/demo/session",
        "DELETE",
        undefined,
        session.csrf_token,
      );
      if (!res.ok && res.status !== 401) {
        setErrorMsg(extractErrorCode(res, "LOGOUT_FAILED"));
        return;
      }
      clearLocalState();
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <section
      data-testid="synthetic-api-console"
      className="mb-8 rounded-lg border border-amber-500/40 bg-slate-950/90 p-6 text-slate-100"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="inline-block rounded bg-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-300">
            INTEGRATED LOCAL SYNTHETIC API — NON-PRODUCTION
          </span>
          <h1 className="mt-2 text-lg font-semibold">
            Live Loopback Synthetic Backend Console (ASII-TR-001)
          </h1>
          <p className="text-xs text-slate-300">
            Connected strictly via server-side loopback proxy (/api/demo/*) to
            isolated synthetic backend. Single authoritative state; no
            production DB, no live AI, no silent fallback to mock.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            data-testid="btn-start-synthetic-session"
            onClick={startAnalystAndReset}
            className="rounded bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-wait disabled:opacity-50"
          >
            {busyAction === "start"
              ? "Initializing..."
              : "Initialize Analyst Session & Reset Case"}
          </button>
          {session.authenticated ? (
            <button
              type="button"
              disabled={isBusy}
              data-testid="btn-logout-synthetic-session"
              onClick={endSession}
              className="rounded border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700 disabled:cursor-wait disabled:opacity-50"
            >
              {busyAction === "logout" ? "Ending..." : "End Session"}
            </button>
          ) : null}
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          data-testid="synthetic-api-error"
          className="mb-4 rounded border border-red-500/50 bg-red-950/60 p-3 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      ) : null}

      {session.authenticated ? (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded border border-slate-800 bg-slate-900/70 p-3 sm:grid-cols-4">
            <div>
              <div className="text-slate-400">Active Role</div>
              <div
                data-testid="synthetic-role"
                className="font-mono font-semibold"
              >
                {session.role}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Case ID</div>
              <div data-testid="synthetic-case-id" className="font-mono">
                {caseId || "—"}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Case Status</div>
              <div data-testid="synthetic-case-status" className="font-mono">
                {caseStatus || "—"}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Evidence / Audit Events</div>
              <div data-testid="synthetic-counts" className="font-mono">
                {evidenceCount} / {timelineCount}
              </div>
            </div>
          </div>

          {session.role === "analyst" ? (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="reviewer-passcode" className="sr-only">
                Reviewer Passcode
              </label>
              <input
                id="reviewer-passcode"
                data-testid="input-reviewer-passcode"
                type="password"
                disabled={isBusy}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Server-verified reviewer passcode"
                className="rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white disabled:opacity-50"
              />
              <button
                type="button"
                disabled={isBusy}
                data-testid="btn-elevate-reviewer"
                onClick={elevateReviewer}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:cursor-wait disabled:opacity-50"
              >
                {busyAction === "elevate"
                  ? "Verifying..."
                  : "Authenticate Reviewer (MLRO)"}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <label htmlFor="mlro-rationale" className="block text-slate-300">
                MLRO Human Review Rationale
              </label>
              <input
                id="mlro-rationale"
                data-testid="input-mlro-rationale"
                type="text"
                disabled={isBusy}
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white disabled:opacity-50"
              />
              <button
                type="button"
                disabled={isBusy || !caseId}
                data-testid="btn-review-and-generate"
                onClick={submitReviewAndGenerateReport}
                className="rounded bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:cursor-wait disabled:opacity-50"
              >
                {busyAction === "review"
                  ? "Submitting..."
                  : "Record MLRO Decision & Generate Backend JSON Report"}
              </button>
            </div>
          )}

          {reportData?.provenance ? (
            <div
              data-testid="synthetic-report-provenance"
              className="rounded border border-emerald-500/40 bg-emerald-950/40 p-3"
            >
              <div className="font-semibold text-emerald-300">
                Backend-Generated Synthetic Report Data (JSON — Not PDF/DOCX
                Export)
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-200">
                source={reportData.provenance.report_source} | mode=
                {reportData.provenance.mode} | synthetic=
                {String(reportData.provenance.synthetic)} | pdf_docx_generated=
                {String(reportData.provenance.pdf_docx_generated)} | role=
                {reportData.provenance.generated_by_role}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
