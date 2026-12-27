import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

test.describe("the mockup's Weekly investment script", () => {
  test("runs in simulation with live highlighting", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    await editor.openWeeklyDca();
    await expect(page.locator("[data-issue]")).toHaveCount(0);
    await editor.shot("10-weekly-dca");

    // Record every block that glows, in order, while the simulation runs.
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      const note = (): void => {
        const type = document.querySelector('[data-run="running"]')?.getAttribute("data-node-type");
        if (type && seen.at(-1) !== type) {
          seen.push(type);
        }
      };
      new MutationObserver(note).observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-run"],
      });
    });
    await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(editor.block("action.buyToken")).toHaveAttribute("data-run", "running");
    await expect(page.locator('[data-active="true"]').first()).toBeAttached();
    await expect(editor.stop).toBeEnabled();
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }),
    ).toBeDisabled();
    await editor.shot("11-running");

    await expect(editor.console).toContainText("■ Finished", { timeout: 20_000 });
    const round = ["safety.checkToken", "action.buyToken", "flow.delay"];
    expect(await page.evaluate("window.seen")).toEqual([
      "trigger.schedule",
      "flow.repeat",
      ...round,
      ...round,
      ...round,
      ...round,
      "action.transfer",
      "output.notify",
    ]);
    await expect(editor.block("action.buyToken").getByRole("status")).toHaveAccessibleName(
      "Done, 4 times",
    );
    await expect(page.locator('[data-active="true"]')).toHaveCount(0);
    await expect(editor.console).toContainText("#4 Buy Token");
    await expect(editor.console).toContainText("Transfer 0.01 ETH from Main");
    await expect(editor.console).toContainText("Notification: Weekly investment done.");

    // Click a block after the run to see its inputs and outputs.
    await editor.header(editor.block("action.buyToken"), "Buy Token").click();
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector.getByRole("region", { name: "Last inputs" })).toContainText("5 USDC");
    await expect(inspector.getByRole("region", { name: "Last outputs" })).toContainText("TEST");
    await editor.shot("12-finished-inspecting");
    await page.getByRole("tab", { name: "Wallets" }).click();
    await expect(inspector).toContainText("1.01 ETH");
    await page.getByRole("tab", { name: "History" }).click();
    await expect(inspector).toContainText("Finished");
    await expect(inspector).toContainText("16 steps");
    expect(editor.problems).toEqual([]);
  });

  test("can be stopped halfway and run again", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    await editor.openWeeklyDca();
    await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(editor.block("action.buyToken")).toHaveAttribute("data-run", "running");
    await editor.stop.click();
    await expect(editor.console).toContainText("■ Stopped");
    await expect(page.locator('[data-run="running"]')).toHaveCount(0);
    await editor.shot("13-stopped");
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }),
    ).toBeEnabled();
  });

  test("shows where and why a run fails", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    await editor.openWeeklyDca();
    const amount = editor.block("action.transfer").getByRole("textbox", { name: "Amount" });
    await amount.fill("999");
    await amount.press("Enter");
    const count = editor.block("flow.repeat").getByRole("textbox", { name: "Times" });
    await count.fill("0");
    await count.press("Enter");
    await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(editor.block("action.transfer")).toHaveAttribute("data-run", "error");
    await expect(editor.console).toContainText(
      /Transfer ✗ The wallet holds .* but 999 ETH is needed/,
    );
    await editor.shot("14-failed");
  });
});
