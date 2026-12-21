import { isValidCaseId } from "@/lib/demo/synthetic-proxy-config";

export interface ResolvedUpstreamRoute {
  upstreamPath: string;
  isReportGenerate: boolean;
  caseId?: string;
}

const SPOOFABLE_CLIENT_FIELDS = new Set([
  "actor",
  "actor_role",
  "role",
  "tenant_id",
  "reviewer",
  "reviewer_role",
]);

export function resolveAllowlistedRoute(
  method: "GET" | "POST",
  segments: string[],
): ResolvedUpstreamRoute | null {
  if (
    segments.some(
      (seg) =>
        seg === "." || seg === ".." || seg.includes("/") || seg.includes("\\"),
    )
  ) {
    return null;
  }

  if (method === "GET" && segments.length === 1 && segments[0] === "me") {
    return { upstreamPath: "/auth/me", isReportGenerate: false };
  }
  if (
    (method === "GET" || method === "POST") &&
    segments.length === 1 &&
    segments[0] === "cases"
  ) {
    return { upstreamPath: "/cases/", isReportGenerate: false };
  }
  if (
    method === "GET" &&
    segments.length === 2 &&
    segments[0] === "cases" &&
    isValidCaseId(segments[1])
  ) {
    return {
      upstreamPath: `/cases/${segments[1]}`,
      isReportGenerate: false,
      caseId: segments[1],
    };
  }
  if (
    method === "POST" &&
    segments.length === 3 &&
    segments[0] === "cases" &&
    isValidCaseId(segments[1]) &&
    (segments[2] === "review" || segments[2] === "reopen")
  ) {
    return {
      upstreamPath: `/cases/${segments[1]}/${segments[2]}`,
      isReportGenerate: false,
      caseId: segments[1],
    };
  }
  if (
    method === "POST" &&
    segments.length === 1 &&
    segments[0] === "evidence"
  ) {
    return { upstreamPath: "/evidence/", isReportGenerate: false };
  }
  if (
    method === "GET" &&
    segments.length === 2 &&
    segments[0] === "evidence" &&
    isValidCaseId(segments[1])
  ) {
    return {
      upstreamPath: `/evidence/case/${segments[1]}`,
      isReportGenerate: false,
      caseId: segments[1],
    };
  }
  if (
    method === "GET" &&
    segments.length === 2 &&
    segments[0] === "timeline" &&
    isValidCaseId(segments[1])
  ) {
    return {
      upstreamPath: `/timeline/case/${segments[1]}`,
      isReportGenerate: false,
      caseId: segments[1],
    };
  }
  if (
    method === "POST" &&
    segments.length === 3 &&
    segments[0] === "reports" &&
    isValidCaseId(segments[1]) &&
    segments[2] === "generate"
  ) {
    return {
      upstreamPath: `/reports/case/${segments[1]}/generate`,
      isReportGenerate: true,
      caseId: segments[1],
    };
  }

  return null;
}

export function sanitizeClientBody(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!SPOOFABLE_CLIENT_FIELDS.has(k)) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}
