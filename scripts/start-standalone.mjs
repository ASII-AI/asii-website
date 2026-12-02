import console from "node:console";
import { cpSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { setTimeout } from "node:timers";

const portRaw = process.env.PORT ?? "3000";
const port = Number.parseInt(portRaw, 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`[asii-website] Invalid PORT: ${portRaw}`);
  process.exit(1);
}

const hostname = (process.env.HOSTNAME || process.env.HOST || "0.0.0.0").trim();
const standaloneDir = resolve(process.cwd(), ".next/standalone");
const serverPath = resolve(standaloneDir, "server.js");
if (!existsSync(serverPath)) {
  console.error(
    "[asii-website] Missing .next/standalone/server.js. Run `npm run build` first.",
  );
  process.exit(1);
}

// Ensure standalone directory has static assets and public files for portable Node serving
const staticSrc = resolve(process.cwd(), ".next/static");
const staticDst = resolve(standaloneDir, ".next/static");
if (existsSync(staticSrc) && !existsSync(staticDst)) {
  cpSync(staticSrc, staticDst, { recursive: true });
}
const publicSrc = resolve(process.cwd(), "public");
const publicDst = resolve(standaloneDir, "public");
if (existsSync(publicSrc) && !existsSync(publicDst)) {
  cpSync(publicSrc, publicDst, { recursive: true });
}

const child = spawn(process.execPath, [serverPath], {
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: String(port),
    HOSTNAME: hostname,
  },
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  child.kill(signal);
  setTimeout(() => {
    child.kill("SIGKILL");
    process.exit(1);
  }, 8000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

child.on("exit", (code, signal) => {
  if (shuttingDown) {
    process.exit(0);
  }
  if (signal) {
    process.exit(1);
  }
  process.exit(code ?? 0);
});
