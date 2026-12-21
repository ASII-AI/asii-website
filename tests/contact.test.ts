import { describe, expect, it } from "vitest";
import {
  CONTACT_FIELD_LIMITS,
  isHoneypotSubmission,
  parseContactSubmission,
  validateCrmWebhookUrl,
} from "../lib/contact";

const validSubmission = {
  name: " Test Analyst ",
  email: "analyst@example.com",
  organisation: " Example Institution ",
  role: "MLRO",
  institutionType: "Bank",
  useCase: "Case continuity",
  timeframe: "Exploring",
  message: "We are evaluating investigation continuity workflows.",
};

describe("parseContactSubmission", () => {
  it("normalises a valid institutional enquiry", () => {
    expect(parseContactSubmission(validSubmission)).toMatchObject({
      name: "Test Analyst",
      organisation: "Example Institution",
      email: "analyst@example.com",
    });
  });

  it("rejects invalid contact details and oversized fields", () => {
    expect(
      parseContactSubmission({ ...validSubmission, email: "invalid" }),
    ).toBeNull();
    expect(
      parseContactSubmission({ ...validSubmission, message: "short" }),
    ).toBeNull();
    expect(
      parseContactSubmission({
        ...validSubmission,
        name: "a".repeat(CONTACT_FIELD_LIMITS.nameMax + 1),
      }),
    ).toBeNull();
    expect(
      parseContactSubmission({
        ...validSubmission,
        organisation: "o".repeat(CONTACT_FIELD_LIMITS.organisationMax + 1),
      }),
    ).toBeNull();
    expect(
      parseContactSubmission({
        ...validSubmission,
        message: "m".repeat(CONTACT_FIELD_LIMITS.messageMax + 1),
      }),
    ).toBeNull();
  });

  it("rejects oversized or pathological email input without regex backtracking", () => {
    const longEmail = "a".repeat(100_000) + "@example.com";
    expect(
      parseContactSubmission({ ...validSubmission, email: longEmail }),
    ).toBeNull();
    expect(
      parseContactSubmission({
        ...validSubmission,
        email: "analyst@" + "x".repeat(100_000) + ".",
      }),
    ).toBeNull();
  });

  it("rejects malformed email syntax while preserving valid addresses", () => {
    for (const email of [
      "analyst@@example.com",
      "analyst@example.",
      "@example.com",
      "analyst@.com",
      "analyst@exam ple.com",
    ]) {
      expect(parseContactSubmission({ ...validSubmission, email })).toBeNull();
    }
    expect(
      parseContactSubmission({
        ...validSubmission,
        email: "team+aml@example.co.uk",
      }),
    ).not.toBeNull();
  });

  it("normalises missing optional fields to empty strings", () => {
    const result = parseContactSubmission({
      name: "Test Analyst",
      email: "analyst@example.com",
      organisation: "Example Institution",
      message: "A sufficiently detailed institutional enquiry.",
    });

    expect(result?.role).toBe("");
    expect(result?.institutionType).toBe("");
  });
});

describe("validateCrmWebhookUrl", () => {
  it("allows public HTTPS webhooks and rejects HTTP, credentials, and private/metadata targets", () => {
    expect(validateCrmWebhookUrl("https://hooks.example.com/asii-intake")).toBe(
      "https://hooks.example.com/asii-intake",
    );

    for (const bad of [
      "http://hooks.example.com/asii-intake",
      "https://user:pass@hooks.example.com/asii-intake",
      "https://127.0.0.1/hook",
      "https://localhost/hook",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/hook",
      "https://172.16.0.1/hook",
      "https://192.168.1.1/hook",
      "https://[::1]/hook",
      "https://2130706433/hook",
    ]) {
      expect(validateCrmWebhookUrl(bad)).toBeNull();
    }
  });
});

describe("isHoneypotSubmission", () => {
  it("detects a populated anti-spam field", () => {
    expect(
      isHoneypotSubmission({
        ...validSubmission,
        website: "https://spam.example",
      }),
    ).toBe(true);
    expect(isHoneypotSubmission({ ...validSubmission, website: "" })).toBe(
      false,
    );
  });
});
