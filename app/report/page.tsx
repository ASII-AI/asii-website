import type { Metadata } from "next";
import { Shell } from "@/components/layout/shell";
import { ReportWorkspace } from "@/components/demo/report-workspace";
import { SyntheticApiConsole } from "@/components/demo/synthetic-api-console";
import { getDemoMode } from "@/lib/runtime-env";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Reporting Workflow Demo",
  robots: { index: false, follow: false },
};

export default function ReportPage() {
  const mode = getDemoMode();
  return (
    <Shell active="/report">
      {mode === "synthetic_api" ? <SyntheticApiConsole /> : null}
      <ReportWorkspace />
    </Shell>
  );
}
