import { validateCrmWebhookUrl } from "./contact";

export type DemoMode = "mock" | "synthetic_api";
export type EnvMap = Record<string, string | undefined>;

export interface RuntimeEnvSummary {
  port: number;
  hostname: string;
  demoMode: DemoMode;
  commitSha: string;
  isVercel: boolean;
  contactConfigured: boolean;
}

const VALID_DEMO_MODES = new Set<DemoMode>(["mock", "synthetic_api"]);

export function getDemoMode(env: EnvMap = process.env): DemoMode {
  const raw = (env.ASII_DEMO_MODE ?? "mock").trim().toLowerCase();
  if (!VALID_DEMO_MODES.has(raw as DemoMode)) {
    throw new Error(
      `Invalid ASII_DEMO_MODE "${raw}". Expected "mock" or "synthetic_api".`,
    );
  }
  return raw as DemoMode;
}

export function getDeploymentCommitSha(env: EnvMap = process.env): string {
  const sha =
    env.RENDER_GIT_COMMIT ||
    env.VERCEL_GIT_COMMIT_SHA ||
    env.ASII_BUILD_SHA ||
    "unknown";
  return sha.trim() || "unknown";
}

export function isVercelRuntime(env: EnvMap = process.env): boolean {
  return env.VERCEL === "1";
}

export function validateRuntimeEnv(
  env: EnvMap = process.env,
): RuntimeEnvSummary {
  const rawPort = env.PORT ?? "3000";
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}". Expected integer 1..65535.`);
  }

  const hostname = (env.HOSTNAME || env.HOST || "0.0.0.0").trim();
  if (!hostname) {
    throw new Error("HOSTNAME/HOST must be a non-empty string.");
  }

  const demoMode = getDemoMode(env);
  const webhookUrl = (env.CRM_WEBHOOK_URL ?? "").trim();
  if (webhookUrl) {
    let parsed: URL;
    try {
      parsed = new URL(webhookUrl);
    } catch {
      throw new Error("CRM_WEBHOOK_URL must be a valid URL.");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("CRM_WEBHOOK_URL must use https:.");
    }
    if (!validateCrmWebhookUrl(webhookUrl)) {
      throw new Error(
        "CRM_WEBHOOK_URL must be a public https: URL without embedded credentials.",
      );
    }
  }

  return {
    port,
    hostname,
    demoMode,
    commitSha: getDeploymentCommitSha(env),
    isVercel: isVercelRuntime(env),
    contactConfigured: Boolean(webhookUrl),
  };
}
