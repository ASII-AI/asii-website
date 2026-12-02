import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DemoCaseProvider } from "@/components/demo/demo-case-provider";
import { ReportWorkspace } from "@/components/demo/report-workspace";

describe("ReportWorkspace", () => {
  it("shows source signal, linked evidence, and human decision placeholders", () => {
    const markup = renderToStaticMarkup(
      createElement(DemoCaseProvider, null, createElement(ReportWorkspace)),
    );

    expect(markup).toContain("ASII-TR-001");
    expect(markup).toContain("SIG-102");
    expect(markup).toContain("EV-002");
    expect(markup).toContain("Watchlist Engine");
    expect(markup).toContain("NEEDS_REVIEW");
    expect(markup).toContain("Counterparty alias overlaps 82%");
    expect(markup).toContain("Synthetic fixture");
    expect(markup).toContain("No analyst rationale recorded.");
    expect(markup).toContain("No MLRO decision recorded.");
  });
});
