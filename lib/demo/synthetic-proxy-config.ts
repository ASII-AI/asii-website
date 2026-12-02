import { getDemoMode, type DemoMode, type EnvMap } from "@/lib/runtime-env";

export interface SyntheticBackendConfig {
  mode: DemoMode;
  baseUrl: string;
  jwtSecret: string;
  sessionSecret: string;
  reviewerPasscode: string;
}

const LOOPBACK_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{2,5})$/;
const CASE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const FORBIDDEN_LIVE_ENV_KEYS = [
  "GROQ_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "TELEGRAM_BOT_TOKEN",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_URL",
] as const;

export function isValidCaseId(caseId: string): boolean {
  return CASE_ID_RE.test(caseId);
}

export function validateLoopbackBackendUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const match = LOOPBACK_URL_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      "ASII_SYNTHETIC_API_BASE_URL must be a loopback http://127.0.0.1:<port> or http://localhost:<port> origin without path or credentials.",
    );
  }
  const port = Number.parseInt(match[2], 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(
      "ASII_SYNTHETIC_API_BASE_URL port must be an unprivileged port (1024..65535).",
    );
  }
  const parsed = new URL(trimmed);
  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      "ASII_SYNTHETIC_API_BASE_URL must not contain credentials, paths, queries, or fragments.",
    );
  }
  return `${parsed.protocol}//${parsed.hostname}:${port}`;
}

export function assertNoProductionCredentials(env: EnvMap = process.env): void {
  const dbUrl = (env.DATABASE_URL ?? "").trim().toLowerCase();
  if (
    dbUrl.includes("postgres") ||
    dbUrl.includes("supabase") ||
    dbUrl.includes("onrender.com")
  ) {
    throw new Error(
      "Synthetic integration refuses to run when production DATABASE_URL is configured.",
    );
  }

  for (const key of FORBIDDEN_LIVE_ENV_KEYS) {
    if ((env[key] ?? "").trim().length > 0) {
      throw new Error(
        `Synthetic integration refuses to run while live provider secret ${key} is configured.`,
      );
    }
  }
}

export function loadSyntheticBackendConfig(
  env: EnvMap = process.env,
): SyntheticBackendConfig {
  const mode = getDemoMode(env);
  if (mode !== "synthetic_api") {
    throw new Error(
      "Synthetic API proxy is disabled while ASII_DEMO_MODE is not synthetic_api.",
    );
  }

  assertNoProductionCredentials(env);

  const baseUrl = validateLoopbackBackendUrl(
    env.ASII_SYNTHETIC_API_BASE_URL ?? "",
  );
  const jwtSecret = (env.ASII_SYNTHETIC_JWT_SECRET ?? "").trim();
  const sessionSecret = (env.ASII_SYNTHETIC_SESSION_SECRET ?? "").trim();
  const reviewerPasscode = (env.ASII_SYNTHETIC_REVIEWER_PASSCODE ?? "").trim();

  if (jwtSecret.length < 32) {
    throw new Error(
      "ASII_SYNTHETIC_JWT_SECRET must be configured server-side with at least 32 characters.",
    );
  }
  if (sessionSecret.length < 32) {
    throw new Error(
      "ASII_SYNTHETIC_SESSION_SECRET must be configured server-side with at least 32 characters.",
    );
  }
  if (reviewerPasscode.length < 12) {
    throw new Error(
      "ASII_SYNTHETIC_REVIEWER_PASSCODE must be configured server-side with at least 12 characters.",
    );
  }

  return {
    mode,
    baseUrl,
    jwtSecret,
    sessionSecret,
    reviewerPasscode,
  };
}
