import { afterEach, describe, expect, it } from "vitest";
import { GET as getHealth } from "@/app/api/health/route";
import {
  getDeploymentCommitSha,
  isVercelRuntime,
  validateRuntimeEnv,
} from "@/lib/runtime-env";

const ORIGINAL_DEMO_MODE = process.env.ASII_DEMO_MODE;
const ORIGINAL_CRM_WEBHOOK_URL = process.env.CRM_WEBHOOK_URL;

afterEach(() => {
  if (ORIGINAL_DEMO_MODE === undefined) {
    delete process.env.ASII_DEMO_MODE;
  } else {
    process.env.ASII_DEMO_MODE = ORIGINAL_DEMO_MODE;
  }
  if (ORIGINAL_CRM_WEBHOOK_URL === undefined) {
    delete process.env.CRM_WEBHOOK_URL;
  } else {
    process.env.CRM_WEBHOOK_URL = ORIGINAL_CRM_WEBHOOK_URL;
  }
});

describe("portable runtime environment & health check", () => {
  it("isolates Vercel Speed Insights outside Vercel runtime", () => {
    expect(isVercelRuntime({})).toBe(false);
    expect(isVercelRuntime({ VERCEL: "1" })).toBe(true);
  });

  it("resolves deployment commit SHA from Render, Vercel, or build env", () => {
    expect(getDeploymentCommitSha({ RENDER_GIT_COMMIT: "abc1234" })).toBe(
      "abc1234",
    );
    expect(getDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: "def5678" })).toBe(
      "def5678",
    );
    expect(getDeploymentCommitSha({ ASII_BUILD_SHA: "ghi9012" })).toBe(
      "ghi9012",
    );
    expect(getDeploymentCommitSha({})).toBe("unknown");
  });

  it("rejects invalid PORT, ASII_DEMO_MODE, or CRM_WEBHOOK_URL", () => {
    expect(() => validateRuntimeEnv({ PORT: "99999" })).toThrow(/PORT/);
    expect(() => validateRuntimeEnv({ ASII_DEMO_MODE: "prod" })).toThrow(
      /ASII_DEMO_MODE/,
    );
    expect(() =>
      validateRuntimeEnv({ CRM_WEBHOOK_URL: "ftp://example.com" }),
    ).toThrow(/CRM_WEBHOOK_URL/);
    expect(() =>
      validateRuntimeEnv({
        CRM_WEBHOOK_URL: "http://hooks.example.com/asii-intake",
      }),
    ).toThrow(/https:/);
    expect(() =>
      validateRuntimeEnv({
        CRM_WEBHOOK_URL: "https://user:pass@hooks.example.com/asii-intake",
      }),
    ).toThrow(/CRM_WEBHOOK_URL/);
    expect(() =>
      validateRuntimeEnv({
        CRM_WEBHOOK_URL: "https://169.254.169.254/latest/meta-data/",
      }),
    ).toThrow(/CRM_WEBHOOK_URL/);
    expect(
      validateRuntimeEnv({
        CRM_WEBHOOK_URL: "https://hooks.example.com/asii-intake",
      }),
    ).toMatchObject({
      contactConfigured: true,
    });
  });

  it("rejects non-HTTPS CRM_WEBHOOK_URL on /api/health consistently with /api/contact", async () => {
    process.env.CRM_WEBHOOK_URL = "http://hooks.example.com/asii-intake";
    const res = await getHealth();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      status: "error",
      error: "RUNTIME_CONFIG_INVALID",
    });
    expect(JSON.stringify(body)).not.toContain("CRM_WEBHOOK_URL");
    expect(JSON.stringify(body)).not.toContain("hooks.example.com");
  });

  it("returns 200 with deployment metadata and no-store cache header on /api/health", async () => {
    const res = await getHealth();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("asii-website");
    expect(body.next_version).toBe("16.4.5");
    expect(body.demo_mode).toBe("mock");
  });

  it("returns static RUNTIME_CONFIG_INVALID without disclosing env names on error", async () => {
    process.env.ASII_DEMO_MODE = "broken_mode_value";
    const res = await getHealth();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      status: "error",
      error: "RUNTIME_CONFIG_INVALID",
    });
    expect(JSON.stringify(body)).not.toContain("ASII_DEMO_MODE");
    expect(JSON.stringify(body)).not.toContain("broken_mode_value");
  });
});
