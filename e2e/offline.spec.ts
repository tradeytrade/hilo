import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

test("with the runner offline, a reload still opens the last script", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  await editor.menu(/^Split Income When/);
  const name = page.getByRole("textbox", { name: "Script name" });
  await expect(name).toHaveValue("Split Income");
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Saved to runner");

  // The runner goes away: this browser's copy opens, and the console says how to start it.
  await page.route("**/api/**", (route) => route.abort());
  await page.reload();
  await expect(name).toHaveValue("Split Income");
  await expect(editor.nodes).not.toHaveCount(0);
  await expect(editor.console).toContainText("Start Hilo with `pnpm start`");
});
