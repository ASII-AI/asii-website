import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": projectRoot,
    },
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["cobertura"],
      reportsDirectory: "coverage",
      include: [
        "app/**/*.{ts,tsx}",
        "components/**/*.{ts,tsx}",
        "data/**/*.ts",
        "lib/**/*.ts",
      ],
      exclude: ["**/*.d.ts", "**/*.config.*"],
    },
  },
});
