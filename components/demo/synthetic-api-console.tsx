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

  async function apiJson(
    path: string,
    method: "GET" | "POST",
    body?: unknown,
    csrf?: string,
  ) {
    const headers: Record<string, string> = {};
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (csrf) {
      headers["X-ASII-CSRF"] = csrf;
    }
    const res = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  async function startAnalystAndReset() {
    setErrorMsg("");
    const sRes = await apiJson("/api/demo/session", "POST", {
      action: "start_analyst",
    });
    if (sRes.status !== 201) {
      setErrorMsg(sRes.data.error ?? "Session start failed");
      return;
    }
    setSession(sRes.data);
    const resetRes = await apiJson(
      "/api/demo/reset",
      "POST",
      {},
      sRes.data.csrf_token,
    );
    if (resetRes.status !== 201) {
      setErrorMsg(resetRes.data.error ?? "SYNTHETIC_BACKEND_UNAVAILABLE");
      return;
    }
    const id = resetRes.data.case.id as string;
    setCaseId(id);
    setCaseStatus(resetRes.data.case.status as string);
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
  }

  async function elevateReviewer() {
    setErrorMsg("");
    const res = await apiJson(
      "/api/demo/session",
      "POST",
      { action: "elevate_reviewer", passcode },
      session.csrf_token,
    );
    if (res.status !== 200) {
      setErrorMsg(res.data.error ?? "Reviewer authorization failed");
      return;
    }
    setSession(res.data);
    setPasscode("");
  }

  async function submitReviewAndGenerateReport() {
    setErrorMsg("");
    if (!caseId) return;
    const revRes = await apiJson(
      `/api/demo/cases/${caseId}/review`,
      "POST",
      { disposition: "CLOSED", rationale },
      session.csrf_token,
    );
    if (revRes.status !== 200) {
      setErrorMsg(revRes.data.detail ?? revRes.data.error ?? "Review failed");
      return;
    }
    setCaseStatus(revRes.data.status);
    const repRes = await apiJson(
      `/api/demo/reports/${caseId}/generate`,
      "POST",
      {},
      session.csrf_token,
    );
    if (repRes.status !== 200) {
      setErrorMsg(
        repRes.data.detail ?? repRes.data.error ?? "Report generation failed",
      );
      return;
    }
    setReportData(repRes.data);
    const tlRes = await apiJson(`/api/demo/timeline/${caseId}`, "GET");
    if (tlRes.status === 200 && Array.isArray(tlRes.data)) {
      setTimelineCount(tlRes.data.length);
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
          <h2 className="mt-2 text-lg font-semibold">
            Live Loopback Synthetic Backend Console (ASII-TR-001)
          </h2>
          <p className="text-xs text-slate-300">
            Connected strictly via server-side loopback proxy (/api/demo/*) to
            isolated synthetic_demo.py. No production DB, no live AI, no silent
            fallback to mock.
          </p>
        </div>
        <button
          type="button"
          data-testid="btn-start-synthetic-session"
          onClick={startAnalystAndReset}
          className="rounded bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
        >
          Initialize Analyst Session &amp; Reset Case
        </button>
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
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Server-verified reviewer passcode"
                className="rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
              />
              <button
                type="button"
                data-testid="btn-elevate-reviewer"
                onClick={elevateReviewer}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Authenticate Reviewer (MLRO)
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
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
              />
              <button
                type="button"
                data-testid="btn-review-and-generate"
                onClick={submitReviewAndGenerateReport}
                className="rounded bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Record MLRO Decision &amp; Generate Backend JSON Report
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
