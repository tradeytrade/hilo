import { devices } from "@playwright/test";
import base from "./playwright.config";

/**
 * `pnpm docs:images`: follows docs/TUTORIAL.md in the real app and takes the pictures of the README
 * and the tutorial. Kept apart from the tests, so a test run never rewrites tracked files.
 */
const servers = [base.webServer ?? []].flat();

export default {
  ...base,
  testDir: "e2e/docs",
  projects: [
    {
      name: "docs",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1360, height: 765 },
        deviceScaleFactor: 2,
        baseURL: servers.find(({ name }) => name === "editor-production")?.url ?? "",
      },
    },
  ],
  webServer: servers.filter(({ name }) =>
    ["chain", "runner", "editor-production"].includes(name ?? ""),
  ),
};
