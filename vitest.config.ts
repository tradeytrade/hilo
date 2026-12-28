import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * Test projects:
 * - unit:        fast, hermetic tests (`*.test.ts`) in packages and the runner. Node environment.
 * - unit-dom:    editor tests that need a DOM (jsdom).
 * - integration: tests that start external processes such as anvil (`*.int.test.ts`).
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: [
            "packages/*/src/**/*.test.ts",
            "apps/runner/src/**/*.test.ts",
            "scripts/**/*.test.ts",
          ],
          exclude: ["**/*.int.test.ts"],
        },
      },
      {
        plugins: [react()],
        test: {
          name: "unit-dom",
          environment: "jsdom",
          include: ["apps/editor/src/**/*.test.{ts,tsx}"],
          setupFiles: ["apps/editor/src/test-setup.ts"],
          // Typing into a rendered form takes seconds on a busy CI machine.
          testTimeout: 15_000,
        },
      },
      {
        test: {
          name: "integration",
          environment: "node",
          include: ["**/src/**/*.int.test.ts"],
          exclude: ["**/node_modules/**"],
          // Stops the run when an RPC setting serves another network than its name says.
          globalSetup: ["./vitest.integration-global-setup.ts"],
          // Takes SOLANA_MAINNET_RPC_URL from .env, so the mainnet-fork tests run locally too.
          setupFiles: ["./vitest.integration-setup.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          fileParallelism: false,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts", "apps/*/src/**/*.{ts,tsx}"],
      exclude: ["**/*.test.{ts,tsx}", "**/testing/**", "**/index.ts", "apps/*/src/main.{ts,tsx}"],
      thresholds: {
        "packages/engine/src/**": { statements: 90, branches: 90, functions: 90, lines: 90 },
      },
      reporter: ["text-summary", "html"],
    },
  },
});
