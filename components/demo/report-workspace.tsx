"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { useDemoCase } from "@/components/demo/demo-case-provider";
import {
  getCaseStage,
  getEvidenceCompleteness,
  getExportDecision,
} from "@/lib/demo/asii-tr-001";

function formatStage(stage: string): string {
  return stage
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function ReportWorkspace() {
  const { state, applyAction, lastError } = useDemoCase();
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const decision = getExportDecision(state);
  const stage = getCaseStage(state);
  const completeness = getEvidenceCompleteness(state);

  const generateReport = () => {
    const result = applyAction({
      type: "GENERATE_REPORT",
      actor: "demo-analyst",
      at: new Date().toISOString(),
    });
    if (result.ok) {
      setExportNotice(
        "DEMO-ONLY review pack generated. No production filing artifact was created.",
      );
    }
  };

  const requestExport = (format: "PDF" | "DOCX") => {
    const result = applyAction({
      type: "REQUEST_EXPORT",
      actor: "demo-analyst",
      at: new Date().toISOString(),
    });
    if (result.ok) {
      setExportNotice(
        `${format} export request recorded in the demo audit trail. File generation remains MOCK / DEMO-ONLY.`,
      );
    }
  };

  return (
    <>
      <h1 className="mb-2 text-2xl font-semibold text-white">
        Human-Reviewed Reporting Preparation Demo
      </h1>
      <p className="mb-2 max-w-3xl text-sm leading-relaxed text-blue-100/70">
        Synthetic demonstration only. This reviewable working material shows how
        signals, evidence, analyst rationale, and review decisions remain
        linked. It is not a production report, regulatory filing, or evidence of
        regulator approval.
      </p>
      <p className="mb-6 text-xs text-blue-100/60">
        {state.caseId} · {formatStage(stage)} · evidence completeness{" "}
        {completeness}% · SYNTHETIC DEMO
      </p>

      {(lastError || exportNotice) && (
        <div className="mb-4 space-y-2" aria-live="polite">
          {lastError && (
            <p className="rounded-lg border border-red-300/30 bg-red-500/10 p-3 text-sm text-red-200">
              {lastError}
            </p>
          )}
          {exportNotice && (
            <p className="rounded-lg border border-cyan-300/20 bg-cyan-500/10 p-3 text-sm text-cyan-100">
              {exportNotice}
            </p>
          )}
        </div>
      )}

      <div className="space-y-4">
        <section aria-labelledby="report-case-summary">
          <Card>
            <h2 id="report-case-summary" className="font-medium text-white">
              Case summary
            </h2>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs text-blue-100/60">Case ID</dt>
                <dd className="mt-1 text-white">{state.caseId}</dd>
              </div>
              <div>
                <dt className="text-xs text-blue-100/60">Current stage</dt>
                <dd className="mt-1 text-white">{formatStage(stage)}</dd>
              </div>
              <div>
                <dt className="text-xs text-blue-100/60">
                  Evidence completeness
                </dt>
                <dd className="mt-1 text-white">{completeness}% · simulated</dd>
              </div>
              <div>
                <dt className="text-xs text-blue-100/60">Report milestone</dt>
                <dd className="mt-1 text-white">
                  {state.reportGeneratedAt ?? "Not generated"}
                </dd>
              </div>
            </dl>
          </Card>
        </section>

        <section aria-labelledby="report-signal-lineage">
          <Card>
            <h2 id="report-signal-lineage" className="font-medium text-white">
              Source signals and evidence lineage
            </h2>
            <p className="mt-1 text-xs text-blue-100/60">
              Source labels and records below are synthetic fixture data. They
              do not connect to a live watchlist or institution.
            </p>
            <div className="mt-3 space-y-3">
              {state.signals.map((signal) => {
                const linkedEvidence = state.evidence.filter(
                  (item) => item.signalId === signal.id,
                );

                return (
                  <article
                    key={signal.id}
                    className="rounded-lg border border-blue-300/10 bg-blue-500/5 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-medium text-white">
                        {signal.signal}
                      </h3>
                      <span className="rounded border border-blue-300/20 px-2 py-1 text-xs text-cyan-100">
                        {signal.id}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-blue-100/80">
                      {signal.explanation}
                    </p>
                    <dl className="mt-3 grid gap-2 text-xs text-blue-100/70 sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <dt>Source label</dt>
                        <dd className="mt-1 text-white">{signal.source}</dd>
                      </div>
                      <div>
                        <dt>Received</dt>
                        <dd className="mt-1 text-white">{signal.timestamp}</dd>
                      </div>
                      <div>
                        <dt>Severity / confidence</dt>
                        <dd className="mt-1 text-white">
                          {signal.severity} /{" "}
                          {Math.round(signal.confidence * 100)}%
                        </dd>
                      </div>
                      <div>
                        <dt>Linked evidence</dt>
                        <dd className="mt-1 text-white">
                          {linkedEvidence.length
                            ? linkedEvidence
                                .map((item) => item.evidenceObjectId)
                                .join(", ")
                            : "None"}
                        </dd>
                      </div>
                    </dl>

                    {linkedEvidence.map((item) => (
                      <div
                        key={item.evidenceObjectId}
                        className="mt-3 rounded-md border border-cyan-300/15 bg-bg/40 p-3 text-xs text-blue-100/75"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-medium text-white">
                            {item.evidenceObjectId} · linked to {item.signalId}
                          </p>
                          <span className="text-cyan-100">
                            {item.verificationState}
                          </span>
                        </div>
                        <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <div>
                            <dt>Source label</dt>
                            <dd className="mt-1 text-white">{item.source}</dd>
                          </div>
                          <div>
                            <dt>Evidence type</dt>
                            <dd className="mt-1 text-white">
                              {item.sourceType}
                            </dd>
                          </div>
                          <div>
                            <dt>Captured</dt>
                            <dd className="mt-1 text-white">
                              {item.capturedAt}
                            </dd>
                          </div>
                          <div>
                            <dt>Evidence record</dt>
                            <dd className="mt-1 text-white">
                              Synthetic fixture
                            </dd>
                          </div>
                        </dl>
                        <p className="mt-2">
                          Analyst evidence action:{" "}
                          {item.analystAction ?? "Not recorded"}
                          {item.rationale ? ` · ${item.rationale}` : ""}
                        </p>
                      </div>
                    ))}
                  </article>
                );
              })}
            </div>
          </Card>
        </section>

        <section aria-labelledby="report-human-review">
          <Card>
            <h2 id="report-human-review" className="font-medium text-white">
              Human review and case disposition
            </h2>
            <p className="mt-1 text-xs text-blue-100/60">
              A recorded demo decision is an attributable workflow action. It is
              not an autonomous AML/KYC or legal conclusion.
            </p>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-blue-300/10 bg-blue-500/5 p-3">
                <h3 className="text-sm font-medium text-white">
                  Analyst rationale
                </h3>
                <p className="mt-2 whitespace-pre-wrap text-sm text-blue-100/80">
                  {state.analystRationale ?? "No analyst rationale recorded."}
                </p>
                <p className="mt-3 text-xs text-blue-100/60">
                  Saved: {state.rationaleSavedAt ?? "Not recorded"}
                </p>
                <p className="mt-1 text-xs text-blue-100/60">
                  Escalated to MLRO: {state.escalatedAt ?? "Not recorded"}
                </p>
              </div>

              <div className="rounded-lg border border-blue-300/10 bg-blue-500/5 p-3">
                <h3 className="text-sm font-medium text-white">MLRO review</h3>
                {state.mlroApproval ? (
                  <>
                    <p className="mt-2 text-sm text-cyan-100">
                      Approved for demo-only reporting preparation
                    </p>
                    <p className="mt-2 text-sm text-blue-100/80">
                      {state.mlroApproval.rationale}
                    </p>
                    <dl className="mt-3 space-y-1 text-xs text-blue-100/60">
                      <div>Reviewer: {state.mlroApproval.reviewer}</div>
                      <div>Decision time: {state.mlroApproval.approvedAt}</div>
                      <div>Audit event: {state.mlroApproval.auditEventId}</div>
                    </dl>
                  </>
                ) : (
                  <p className="mt-2 text-sm text-amber-100">
                    No MLRO decision recorded.
                  </p>
                )}
              </div>
            </div>
          </Card>
        </section>

        <section aria-labelledby="report-audit-trail">
          <Card>
            <h2 id="report-audit-trail" className="font-medium text-white">
              Audit trail
            </h2>
            <div className="mt-3 max-h-80 space-y-2 overflow-y-auto text-xs text-blue-100/70">
              {state.auditEvents.length === 0 ? (
                <p>No audit events recorded yet.</p>
              ) : (
                state.auditEvents.map((event) => (
                  <article
                    key={event.auditEventId}
                    className="rounded-lg border border-blue-300/10 bg-blue-500/5 p-3"
                  >
                    <p className="text-white">
                      {event.auditEventId} · {event.eventType}
                    </p>
                    <p className="mt-1">
                      {event.actor} · {event.occurredAt}
                    </p>
                    {event.details && (
                      <dl className="mt-2 grid gap-1 sm:grid-cols-2">
                        {Object.entries(event.details).map(([key, value]) => (
                          <div key={key}>
                            <dt className="inline">{key}: </dt>
                            <dd className="inline break-words">
                              {String(value)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </article>
                ))
              )}
            </div>
          </Card>
        </section>

        <section aria-labelledby="report-export-gate">
          <Card>
            <h2 id="report-export-gate" className="font-medium text-white">
              Demo export gate
            </h2>
            <p className="mt-2 text-xs text-blue-100/70">
              Requires saved analyst rationale, MLRO escalation, a current
              completeness check, and an MLRO decision. Export files remain mock
              outputs.
            </p>

            {!decision.allowed && (
              <ul className="mt-3 space-y-1 text-xs text-amber-200">
                {decision.blockers.map((blocker) => (
                  <li key={blocker}>• {blocker}</li>
                ))}
              </ul>
            )}

            <button
              type="button"
              disabled={!decision.allowed || Boolean(state.reportGeneratedAt)}
              onClick={generateReport}
              className="mt-4 w-full rounded-lg border border-blue-300/25 bg-blue-500/10 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              {state.reportGeneratedAt
                ? "MLRO Review Pack Generated"
                : "Generate MLRO Review Pack"}
            </button>

            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={!decision.allowed || !state.reportGeneratedAt}
                onClick={() => requestExport("PDF")}
                className="w-full rounded-lg border border-blue-300/25 bg-blue-500/10 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40"
              >
                Export PDF (Mock)
              </button>
              <button
                type="button"
                disabled={!decision.allowed || !state.reportGeneratedAt}
                onClick={() => requestExport("DOCX")}
                className="w-full rounded-lg border border-blue-300/25 bg-blue-500/10 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40"
              >
                Export DOCX (Mock)
              </button>
            </div>

            <p className="mt-4 text-xs text-blue-100/65">
              Eligibility: {decision.allowed ? "OPEN" : "BLOCKED"} · Report
              generated: {state.reportGeneratedAt ?? "Not yet"}
            </p>
          </Card>
        </section>
      </div>
    </>
  );
}
