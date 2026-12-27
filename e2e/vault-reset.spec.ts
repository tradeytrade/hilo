import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { VAULT_PASSWORD } from "./runner-data";
import { test } from "./test";

// The last project: it resets the vault `vault.spec.ts` made in the E2E runner's throwaway data
// folder, so nothing may need that vault afterwards.
test("reset the development vault: see what goes, confirm, start again", async ({ page }) => {
  test.setTimeout(180_000);
  const editor = new EditorPage(page);
  await editor.open();
  const inspector = page.getByRole("complementary", { name: "Inspector" });

  // A saved script whose Transfer picks two of the vault's wallets.
  await page.getByLabel("Import script file").setInputFiles({
    name: "pay.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        id: "scr_pay_savings",
        name: "Pay Savings",
        settings: { chainDefault: "anvil-base-fork" },
        nodes: [
          { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
          { id: "t", type: "action.transfer", position: { x: 320, y: 0 } },
        ],
        edges: [{ id: "e", from: { node: "start", pin: "exec" }, to: { node: "t", pin: "exec" } }],
      }),
    ),
  });
  const transfer = editor.block("action.transfer");
  await transfer.getByRole("combobox", { name: "From" }).selectOption("Main");
  await transfer.getByRole("combobox", { name: "To", exact: true }).selectOption("Savings");
  await expect(transfer.locator('[data-issue="error"]')).toHaveCount(1); // the amount is not set
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Saved to runner");

  await inspector.getByRole("tab", { name: "Wallets" }).click();
  if (await inspector.getByText("The vault is locked").isVisible()) {
    await inspector.getByLabel("Password", { exact: true }).fill(VAULT_PASSWORD);
    await inspector.getByRole("button", { name: "Unlock" }).click();
  }
  await inspector.getByRole("button", { name: "Reset development vault…" }).click();
  const dialog = page.getByRole("dialog", { name: "Reset the development vault?" });
  const removed = dialog.getByRole("region", { name: "What is removed" });
  await expect(removed).toContainText("Main");
  await expect(removed).toContainText("Savings");
  await expect(removed).toContainText(/Your \d+ saved scripts?, spending limits/);
  // Every testnet, Devnet and mainnet (read only) is read before the reset can happen.
  const held = dialog.getByRole("region", { name: "What the wallets hold" });
  const button = dialog.getByRole("button", { name: "Reset vault" });
  await dialog.getByLabel("Vault password").fill(VAULT_PASSWORD);
  await dialog.getByLabel(/to confirm$/).fill("reset development vault");
  await expect(held).toHaveAttribute("aria-busy", "false", { timeout: 90_000 });
  await page.screenshot({ path: "artifacts/track2/01-reset-dialog.png" });
  await expect(button).toBeEnabled();
  await button.click();

  // The "Create vault" flow, an empty history, and the script still here asking for wallets.
  await expect(dialog).toHaveCount(0);
  await expect(inspector).toContainText("Create your development vault");
  await expect(editor.console).toContainText("The development vault was reset.");
  await expect(editor.console).not.toContainText("The vault is locked.");
  await page.screenshot({ path: "artifacts/track2/02-after-reset.png" });
  await inspector.getByRole("tab", { name: "History" }).click();
  await expect(inspector.getByRole("listitem").filter({ hasText: "Base fork" })).toHaveCount(0);
  await transfer.click();
  await inspector.getByRole("tab", { name: "Properties" }).click();
  await expect(inspector).toContainText("this wallet is not in Hilo");
  await page.screenshot({ path: "artifacts/track2/03-script-asks-for-wallets.png" });
  await page.getByRole("button", { name: "Script menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Pay Savings (open)" })).toBeVisible();
  await page.keyboard.press("Escape");
});
