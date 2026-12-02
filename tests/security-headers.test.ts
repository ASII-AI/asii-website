import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("security headers and standalone portability", () => {
  it("enables standalone output for portable Node.js deployment", () => {
    expect(nextConfig.output).toBe("standalone");
  });

  it("applies the public-site security header baseline including HSTS to every route", async () => {
    const headers = await nextConfig.headers?.();

    expect(headers).toEqual([
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ],
      },
    ]);
  });
});
