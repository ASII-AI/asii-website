import { NextResponse } from "next/server";
import nextPkg from "next/package.json";
import { validateRuntimeEnv } from "@/lib/runtime-env";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const runtime = validateRuntimeEnv();
    return NextResponse.json(
      {
        status: "ok",
        service: "asii-website",
        commit_sha: runtime.commitSha,
        next_version: nextPkg.version,
        demo_mode: runtime.demoMode,
        contact_configured: runtime.contactConfigured,
        hosting_runtime: runtime.isVercel ? "vercel" : "portable-node",
        uptime_seconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      },
    );
  } catch (error) {
    return NextResponse.json(
      {
        status: "error",
        error:
          error instanceof Error
            ? error.message
            : "Runtime configuration validation failed",
      },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      },
    );
  }
}
