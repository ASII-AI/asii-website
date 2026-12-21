import { getDemoMode, type DemoMode, type EnvMap } from "@/lib/runtime-env";

export type SyntheticAuthMode =
  "preissued_backend_token" | "backend_token_exchange";

export interface SyntheticBackendConfig {
  mode: DemoMode;
  baseUrl: string;
  sessionSecret: string;
  reviewerPasscode: string;
  allowedTenantIds: readonly string[];
  authMode: SyntheticAuthMode;
  analystToken?: string;
  reviewerToken?: string;
  analystUsername?: string;
  analystPassword?: string;
  reviewerUsername?: string;
  reviewerPassword?: string;
}

const LOOPBACK_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{2,5})$/;
const CASE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CANONICAL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORBIDDEN_LIVE_ENV_KEYS = [
  "GROQ_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "TELEGRAM_BOT_TOKEN",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_URL",
  "JWT_SECRET_KEY",
  "ASII_SYNTHETIC_JWT_SECRET",
  "INTERNAL_SERVICE_TOKEN",
] as const;

export function isValidCaseId(caseId: string): boolean {
  return CASE_ID_RE.test(caseId);
}

export function isCanonicalUuid(value: string): boolean {
  return value.length === 36 && CANONICAL_UUID_RE.test(value);
}

export function parseAllowedTenantIds(env: EnvMap = process.env): string[] {
  const raw = (
    env.ASII_SYNTHETIC_ALLOWED_TENANT_IDS ??
    env.ASII_SYNTHETIC_TENANT_ID ??
    ""
  ).trim();
  if (!raw) {
    throw new Error(
      "Explicit provisioned synthetic tenant UUID allowlist is required.",
    );
  }
  const parts = raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
  if (parts.length === 0) {
    throw new Error(
      "Explicit provisioned synthetic tenant UUID allowlist is required.",
    );
  }
  const unique = new Set<string>();
  for (const id of parts) {
    if (!isCanonicalUuid(id)) {
      throw new Error(
        "Synthetic tenant identifier must be a canonical 36-character UUID.",
      );
    }
    unique.add(id);
  }
  return Array.from(unique);
}

export function validateLoopbackBackendUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const match = LOOPBACK_URL_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      "Synthetic backend URL must be a loopback http://127.0.0.1:<port> or http://localhost:<port> origin.",
    );
  }
  const port = Number.parseInt(match[2], 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(
      "Synthetic backend port must be an unprivileged port (1024..65535).",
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
      "Synthetic backend URL must not contain credentials, paths, queries, or fragments.",
    );
  }
  return `${parsed.protocol}//${parsed.hostname}:${port}`;
}

const FORBIDDEN_DB_HOST_SUFFIXES = [
  "onrender.com",
  "supabase.co",
  "supabase.com",
] as const;

function hasForbiddenDbHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return FORBIDDEN_DB_HOST_SUFFIXES.some(
    (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`),
  );
}

export function assertNoProductionCredentials(env: EnvMap = process.env): void {
  const rawDbUrl = (env.DATABASE_URL ?? "").trim();
  if (rawDbUrl.length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(rawDbUrl);
    } catch {
      throw new Error(
        "Synthetic integration refuses to run with production database configuration.",
      );
    }
    if (
      parsed.protocol.toLowerCase() !== "sqlite:" ||
      hasForbiddenDbHost(parsed.hostname)
    ) {
      throw new Error(
        "Synthetic integration refuses to run with production database configuration.",
      );
    }
  }

  for (const key of FORBIDDEN_LIVE_ENV_KEYS) {
    if ((env[key] ?? "").trim().length > 0) {
      throw new Error(
        "Synthetic integration refuses to run when live or backend signing credentials are present.",
      );
    }
  }
}

function resolveAuthMode(env: EnvMap): SyntheticAuthMode {
  const raw = (env.ASII_SYNTHETIC_AUTH_MODE ?? "preissued_backend_token")
    .trim()
    .toLowerCase();
  if (raw === "preissued_backend_token" || raw === "backend_token_exchange") {
    return raw;
  }
  throw new Error("Unsupported synthetic upstream authentication mode.");
}

export function loadSyntheticBackendConfig(
  env: EnvMap = process.env,
): SyntheticBackendConfig {
  const mode = getDemoMode(env);
  if (mode !== "synthetic_api") {
    throw new Error("Synthetic API proxy is disabled.");
  }

  assertNoProductionCredentials(env);

  const baseUrl = validateLoopbackBackendUrl(
    env.ASII_SYNTHETIC_API_BASE_URL ?? "",
  );
  const sessionSecret = (env.ASII_SYNTHETIC_SESSION_SECRET ?? "").trim();
  const reviewerPasscode = (env.ASII_SYNTHETIC_REVIEWER_PASSCODE ?? "").trim();
  const allowedTenantIds = parseAllowedTenantIds(env);
  const authMode = resolveAuthMode(env);

  if (sessionSecret.length < 32) {
    throw new Error("Session signing secret must be at least 32 characters.");
  }
  if (reviewerPasscode.length < 12) {
    throw new Error("Reviewer passcode must be at least 12 characters.");
  }

  if (authMode === "preissued_backend_token") {
    const analystToken = (env.ASII_SYNTHETIC_ANALYST_TOKEN ?? "").trim();
    const reviewerToken = (env.ASII_SYNTHETIC_REVIEWER_TOKEN ?? "").trim();
    if (!analystToken || !reviewerToken) {
      throw new Error(
        "Pre-issued backend analyst and reviewer tokens are required.",
      );
    }
    return {
      mode,
      baseUrl,
      sessionSecret,
      reviewerPasscode,
      allowedTenantIds,
      authMode,
      analystToken,
      reviewerToken,
    };
  }

  const analystUsername = (env.ASII_SYNTHETIC_ANALYST_USERNAME ?? "").trim();
  const analystPassword = (env.ASII_SYNTHETIC_ANALYST_PASSWORD ?? "").trim();
  const reviewerUsername = (env.ASII_SYNTHETIC_REVIEWER_USERNAME ?? "").trim();
  const reviewerPassword = (env.ASII_SYNTHETIC_REVIEWER_PASSWORD ?? "").trim();
  if (!analystUsername || !analystPassword) {
    throw new Error(
      "Backend token exchange requires configured analyst credentials.",
    );
  }
  if (
    (reviewerUsername && !reviewerPassword) ||
    (!reviewerUsername && reviewerPassword)
  ) {
    throw new Error(
      "Backend token exchange reviewer credentials must be paired.",
    );
  }

  return {
    mode,
    baseUrl,
    sessionSecret,
    reviewerPasscode,
    allowedTenantIds,
    authMode,
    analystUsername,
    analystPassword,
    reviewerUsername: reviewerUsername || undefined,
    reviewerPassword: reviewerPassword || undefined,
  };
}
