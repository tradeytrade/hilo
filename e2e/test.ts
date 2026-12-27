import { test as base } from "@playwright/test";
import { RUNNER } from "./runner-data";

/**
 * Playwright's `test`, for pages that connect to the runner: each ends its session when its test is
 * over. The runner allows 20 at once, so the suite would otherwise run out as it grows.
 */
export const test = base.extend<{ endSession: undefined }>({
  endSession: [
    async ({ page }, use) => {
      await use(undefined);
      const stored = await page
        .evaluate(() => Object.values(sessionStorage).join(" "))
        .catch(() => ""); // the page never opened, or has closed
      const session = /[0-9a-f]{32}\.[0-9a-f]{64}/.exec(stored)?.[0];
      if (session !== undefined) {
        await fetch(`${RUNNER}/api/v1/session`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${session}` },
        });
      }
    },
    { auto: true },
  ],
});
