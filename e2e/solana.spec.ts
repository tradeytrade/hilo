import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

test("a Solana script names its networks, simulates, and says where it would run", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const banner = page.getByRole("banner");
  await expect(banner.getByLabel("Network: Base")).toBeVisible();

  await editor.menu(/^Weekly DCA on Solana ?Every/);
  await expect(banner.getByLabel("Network: Solana")).toBeVisible();
  await expect(page.locator("[data-issue]")).toHaveCount(0);
  await banner.getByRole("button", { name: "Simulate", exact: true }).click();
  await expect(editor.console).toContainText("Swap 0.01 SOL for");
  await expect(editor.console).toContainText("■ Finished");

  await page.getByRole("radio", { name: /Testnet/ }).click();
  await expect(banner.getByRole("button", { name: "Run on Solana Devnet" })).toBeVisible();
  await page.getByRole("radio", { name: /Fork/ }).click();
  await expect(banner.getByLabel("Network: Solana fork")).toBeVisible();
  await page.keyboard.press("f");
  await page.waitForTimeout(300); // framing is animated
  await page.screenshot({ path: "artifacts/m7/01-solana-template.png" });

  // The family is part of the script: changing it is one undo step, and mixing is reported.
  await banner.getByRole("button", { name: /^Network: / }).click();
  await page.getByRole("menuitemradio", { name: /^Base fork/ }).click();
  await expect(page.locator("[data-issue]").first()).toBeVisible();
  await banner.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("[data-issue]")).toHaveCount(0);
  expect(editor.problems).toEqual([]);
});

test("Create and Launch and Sell All Holdings simulate from start to end", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  const simulate = page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true });

  await editor.menu(/^Create and Launch ?Create your/);
  await editor.block("token.create").click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Properties" }).click();
  await page.keyboard.press("f");
  await simulate.click();
  await expect(editor.console).toContainText("your token is ready, and its supply is final");
  await expect(editor.console).toContainText("■ Finished");
  await page.screenshot({ path: "artifacts/m7/20-create-and-launch.png" });

  await editor.menu(/^Sell All Holdings ?Sell every/);
  await page.keyboard.press("f");
  await simulate.click();
  await expect(editor.console).toContainText(/Sold 2 of 2 for .* SOL\. 0 failed\./);
  await expect(editor.console).toContainText("■ Finished");
  await page.screenshot({ path: "artifacts/m7/21-sell-all-holdings.png" });
  expect(editor.problems).toEqual([]);
});
