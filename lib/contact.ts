export type ContactSubmission = {
  name: string;
  email: string;
  organisation: string;
  role: string;
  institutionType: string;
  useCase: string;
  timeframe: string;
  message: string;
};

export const MAX_CONTACT_REQUEST_BYTES = 16 * 1024;

export const CONTACT_FIELD_LIMITS = {
  nameMin: 2,
  nameMax: 120,
  emailMax: 254,
  organisationMin: 2,
  organisationMax: 160,
  roleMax: 120,
  institutionTypeMax: 80,
  useCaseMax: 100,
  timeframeMax: 60,
  messageMin: 10,
  messageMax: 4000,
  honeypotMax: 256,
} as const;

function isValidEmail(email: string): boolean {
  // Bound user-controlled input before validation to avoid costly processing.
  if (email.length === 0 || email.length > CONTACT_FIELD_LIMITS.emailMax) {
    return false;
  }

  const at = email.indexOf("@");
  const dot = email.lastIndexOf(".");
  return (
    at > 0 &&
    at === email.lastIndexOf("@") &&
    dot > at + 1 &&
    dot < email.length - 1 &&
    !/\s/u.test(email)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  return value.trim();
}

export function isHoneypotSubmission(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const raw = optionalString(value.website);
  return raw !== null && raw.length > 0;
}

export function parseContactSubmission(
  value: unknown,
): ContactSubmission | null {
  if (!isRecord(value)) {
    return null;
  }

  const name = optionalString(value.name);
  const email = optionalString(value.email);
  const organisation = optionalString(value.organisation);
  const role = optionalString(value.role);
  const institutionType = optionalString(value.institutionType);
  const useCase = optionalString(value.useCase);
  const timeframe = optionalString(value.timeframe);
  const message = optionalString(value.message);

  if (
    name === null ||
    email === null ||
    organisation === null ||
    role === null ||
    institutionType === null ||
    useCase === null ||
    timeframe === null ||
    message === null
  ) {
    return null;
  }

  if (
    name.length < CONTACT_FIELD_LIMITS.nameMin ||
    name.length > CONTACT_FIELD_LIMITS.nameMax ||
    !isValidEmail(email) ||
    organisation.length < CONTACT_FIELD_LIMITS.organisationMin ||
    organisation.length > CONTACT_FIELD_LIMITS.organisationMax ||
    role.length > CONTACT_FIELD_LIMITS.roleMax ||
    institutionType.length > CONTACT_FIELD_LIMITS.institutionTypeMax ||
    useCase.length > CONTACT_FIELD_LIMITS.useCaseMax ||
    timeframe.length > CONTACT_FIELD_LIMITS.timeframeMax ||
    message.length < CONTACT_FIELD_LIMITS.messageMin ||
    message.length > CONTACT_FIELD_LIMITS.messageMax
  ) {
    return null;
  }

  return {
    name,
    email,
    organisation,
    role,
    institutionType,
    useCase,
    timeframe,
    message,
  };
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fe80:") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("::ffff:")
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number.parseInt(n, 10));
    if (octets.some((n) => n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  // Block decimal/hex integer IP encodings (e.g. 2130706433 or 0x7f000001)
  if (/^\d+$/.test(lower) || /^0x[0-9a-f]+$/i.test(lower)) {
    return true;
  }

  return false;
}

export function validateCrmWebhookUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (!parsed.hostname || isPrivateOrDisallowedHost(parsed.hostname)) {
    return null;
  }

  return parsed.toString();
}
