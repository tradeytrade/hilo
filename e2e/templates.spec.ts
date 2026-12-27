import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

const TEMPLATES = [
  { name: "Weekly DCA", blocks: 6 },
  { name: "Weekly DCA on Solana", blocks: 6 },
  { name: "Split Income", blocks: 7 },
  { name: "Sweep to Savings", blocks: 9 },
  { name: "Create and Launch", blocks: 5 },
  { name: "Sell All Holdings", blocks: 6 },
  { name: "Clean up empty wallets", blocks: 4 },
  // Last: the rest of the test goes on with it.
  { name: "Safe Buy with Check", blocks: 8 },
] as const;

test("each template opens with your wallets, with no problems", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  for (const { name, blocks } of TEMPLATES) {
    // The description follows the name: "Weekly DCA" alone would match two templates.
    await editor.menu(new RegExp(`^${name} ?(Every|When|Create|Sell|Remove)`));
    await expect(page.getByRole("textbox", { name: "Script name" })).toHaveValue(name);
    // The blocks, and the comment that explains the template.
    await expect(editor.nodes).toHaveCount(blocks + 1);
    // Safe Buy leaves its token for you: its Token block says so until an address is pasted.
    await expect(page.locator("[data-issue]")).toHaveCount(name === "Safe Buy with Check" ? 1 : 0);
  }
  await editor.block("data.token").click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Properties" }).click();
  const address = inspector.getByRole("textbox", { name: "Address" });
  await expect(address).toHaveValue("");
  await address.fill("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  await address.press("Enter");
  await expect(page.locator("[data-issue]")).toHaveCount(0);
  // The last one, framed, for the screenshot; then simulated.
  await page.keyboard.press("f");
  await page.waitForTimeout(300); // framing is animated
  await page.screenshot({ path: "artifacts/m6/06-template-safe-buy.png" });
  await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
  await expect(editor.console).toContainText("Safe Buy: bought.");
  await expect(editor.console).toContainText("■ Finished");
  expect(editor.problems).toEqual([]);
});
