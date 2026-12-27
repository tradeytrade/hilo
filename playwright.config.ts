import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import {
  MAINNET_RUNNER_PORT,
  RUNNER_PORT,
  e2eDataDir,
  linkFile,
  mainnetDataDir,
} from "./e2e/runner-data";

// Ports differ from `pnpm dev` (5173/4317) so E2E runs never touch a running dev session.
const EDITOR_PORT = 5183;
const PRODUCTION_PORT = 5184; // performance is measured on the production build
const MAINNET_PORT = 5185; // the production build, on the runner with mainnet on
/** Nothing listens there. */
const NOWHERE = "http://127.0.0.1:1";
const CHAIN_PORT = 8555; // a plain local chain; the forks of `pnpm fork` use 8545 to 8549
const isCI = process.env.CI !== undefined;

// A fresh, empty folder per run, so the runner starts without a vault.
const dataDir = e2eDataDir();

export default defineConfig({
  testDir: "e2e",
  globalTeardown: "./e2e/teardown.ts",
  outputDir: "test-results",
  forbidOnly: isCI,
  retries: 0,
  reporter: isCI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${String(EDITOR_PORT)}`,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testIgnore: [
        "docs/**", // `pnpm docs:images`
        "performance.spec.ts",
        "timings.spec.ts",
        "vault.spec.ts",
        "mainnet.spec.ts",
        "vault-reset.spec.ts",
      ],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 800 } },
    },
    {
      // After the others: it creates the shared runner's vault.
      name: "vault",
      testMatch: "vault.spec.ts",
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 800 } },
    },
    {
      // On its own runner and editor, but after the others: the performance tests run alone.
      name: "mainnet",
      testMatch: "mainnet.spec.ts",
      dependencies: ["vault"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 800 },
        baseURL: `http://127.0.0.1:${String(MAINNET_PORT)}`,
      },
    },
    {
      // After the others, so nothing else competes for the CPU while measuring.
      name: "performance",
      testMatch: /(performance|timings)\.spec\.ts/,
      dependencies: ["mainnet"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 800 },
        // HILO_PERF_BASE_URL measures another server (the dev one, as a comparison).
        baseURL: process.env.HILO_PERF_BASE_URL ?? `http://127.0.0.1:${String(PRODUCTION_PORT)}`,
        trace: "off",
      },
    },
    {
      // Last: it resets the vault the others use.
      name: "reset",
      testMatch: "vault-reset.spec.ts",
      dependencies: ["performance"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 800 } },
    },
  ],
  webServer: [
    {
      name: "chain",
      command: "pnpm exec tsx scripts/fork.ts --plain",
      url: `http://127.0.0.1:${String(CHAIN_PORT)}`,
      env: { HILO_FORK_RPC_URL: `http://127.0.0.1:${String(CHAIN_PORT)}` },
      reuseExistingServer: false,
    },
    {
      name: "runner",
      // The bundle, as `pnpm start` runs it.
      command:
        "pnpm --filter @hilo/runner build && node --enable-source-maps apps/runner/dist/main.js",
      url: `http://127.0.0.1:${String(RUNNER_PORT)}/api/v1/health`,
      env: {
        HILO_RUNNER_PORT: String(RUNNER_PORT),
        HILO_ENABLE_MAINNET: "false",
        HILO_DATA_DIR: dataDir,
        HILO_LINK_FILE: linkFile(),
        HILO_FORK_RPC_URL: `http://127.0.0.1:${String(CHAIN_PORT)}`,
        // Nothing listens there: this fork never runs, whatever else does on this computer.
        HILO_ARBITRUM_FORK_RPC_URL: NOWHERE,
        HILO_EDITOR_ORIGINS: [EDITOR_PORT, PRODUCTION_PORT]
          .map((port) => `http://127.0.0.1:${String(port)}`)
          .join(","),
      },
      reuseExistingServer: false,
    },
    {
      name: "runner-mainnet",
      // The bundle the runner above built (servers start in order). Every mainnet RPC leads
      // nowhere, or is unset to show what the editor says then: no real chain is ever read.
      command: "node --enable-source-maps apps/runner/dist/main.js",
      url: `http://127.0.0.1:${String(MAINNET_RUNNER_PORT)}/api/v1/health`,
      env: {
        HILO_RUNNER_PORT: String(MAINNET_RUNNER_PORT),
        HILO_ENABLE_MAINNET: "true",
        HILO_DATA_DIR: mainnetDataDir(),
        HILO_LINK_FILE: join(mainnetDataDir(), "open-link.txt"),
        HILO_FORK_RPC_URL: `http://127.0.0.1:${String(CHAIN_PORT)}`,
        BASE_RPC_URL: NOWHERE,
        ARBITRUM_RPC_URL: "",
        OPTIMISM_RPC_URL: NOWHERE,
        POLYGON_RPC_URL: NOWHERE,
        BNB_RPC_URL: NOWHERE,
        ETHEREUM_RPC_URL: NOWHERE,
        SOLANA_MAINNET_RPC_URL: NOWHERE,
        HILO_EDITOR_ORIGINS: `http://127.0.0.1:${String(MAINNET_PORT)}`,
      },
      reuseExistingServer: false,
    },
    {
      name: "editor-production",
      command: `pnpm --filter @hilo/editor exec vite build --logLevel warn && pnpm --filter @hilo/editor exec vite preview --port ${String(PRODUCTION_PORT)}`,
      url: `http://127.0.0.1:${String(PRODUCTION_PORT)}`,
      env: { HILO_RUNNER_PORT: String(RUNNER_PORT) },
      reuseExistingServer: false,
    },
    {
      name: "editor-mainnet",
      // Serves what editor-production built.
      command: `pnpm --filter @hilo/editor exec vite preview --port ${String(MAINNET_PORT)} --bypass-lock`,
      url: `http://127.0.0.1:${String(MAINNET_PORT)}`,
      env: { HILO_RUNNER_PORT: String(MAINNET_RUNNER_PORT) },
      reuseExistingServer: false,
    },
    {
      name: "editor",
      // Its own port: the tests run while a `pnpm dev` or `pnpm start` of yours is open, which
      // Vite 8's process lock would otherwise refuse.
      command: `pnpm --filter @hilo/editor exec vite --port ${String(EDITOR_PORT)} --bypass-lock`,
      url: `http://127.0.0.1:${String(EDITOR_PORT)}`,
      env: { HILO_RUNNER_PORT: String(RUNNER_PORT) },
      reuseExistingServer: false,
    },
  ],
});
