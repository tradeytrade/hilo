import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { EditorPage } from "../editor-page";
import { VAULT_PASSWORD } from "../runner-data";
import { test } from "../test";

const image = (name: string): string => `docs/assets/${name}.png`;
const USDC_ON_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/** Every picture shows a finished screen: no animation, no text cursor, no hover. */
async function shot(page: Page, name: string): Promise<void> {
  await page.mouse.move(2, 400);
  await page.waitForTimeout(400);
  await page.screenshot({ path: image(name), animations: "disabled", caret: "hide" });
}

test.describe.configure({ mode: "serial" });

test("the README's picture: a template, simulated", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  await editor.menu(/^Safe Buy with Check/);
  const token = editor.block("data.token");
  await editor.header(token, "Token").click();
  const address = page.getByRole("complementary").getByRole("textbox", { name: "Address" });
  await address.fill(USDC_ON_BASE);
  await address.press("Enter");
  await editor.header(editor.block("safety.checkToken"), "Token Safety Check").click();
  await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
  await expect(editor.console).toContainText("■ Finished");
  await shot(page, "editor");
  expect(editor.problems).toEqual([]);
});

test("the tutorial, as written", async ({ page }) => {
  test.setTimeout(120_000);
  const editor = new EditorPage(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await editor.open();

  // 2. Build it.
  const run = await editor.dragBlock("On Run", 60, 120);
  const transfer = await editor.dragBlock("Transfer", 330, 120);
  const notify = await editor.dragBlock("Notify", 620, 120);
  await editor.connect(editor.output(run, "Out"), editor.input(transfer, "In"));
  await editor.connect(editor.output(transfer, "Out"), editor.input(notify, "In"));
  await expect(editor.wires).toHaveCount(2);
  const choose = async (): Promise<void> => {
    await transfer.getByRole("combobox", { name: "From" }).selectOption("Main");
    await transfer.getByRole("combobox", { name: "To", exact: true }).selectOption("Savings");
  };
  await choose();
  const amount = transfer.getByRole("textbox", { name: "Amount" });
  await amount.fill("0.25");
  await amount.press("Enter");
  const message = notify.getByRole("textbox", { name: "Message" });
  await message.fill("Savings paid.");
  await message.press("Enter");
  await shot(page, "tutorial-1-build");

  // 3. Simulate it.
  await inspector.getByRole("tab", { name: "Wallets" }).click();
  await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
  await expect(editor.console).toContainText("■ Finished");
  await expect(inspector).toContainText("1.25 ETH");
  await shot(page, "tutorial-2-simulate");

  // 4. A vault and two wallets.
  await inspector.getByLabel("Password", { exact: true }).fill(VAULT_PASSWORD);
  await inspector.getByLabel("Repeat the password").fill(VAULT_PASSWORD);
  await inspector.getByRole("button", { name: "Create vault" }).click();
  const list = page.getByRole("list", { name: "Recovery words" }).getByRole("listitem");
  await expect(list).toHaveCount(24);
  const words = (await list.allTextContents()).map((item) => item.replace(/^\d+\.\s*/, "").trim());
  await inspector.getByRole("button", { name: "I wrote them down" }).click();
  for (const input of await page.getByRole("textbox", { name: /^Word \d+$/ }).all()) {
    const position = Number((await input.getAttribute("aria-label"))?.replace("Word ", ""));
    await input.fill(words[position - 1] ?? "");
  }
  await page.getByRole("button", { name: "Verify" }).click();
  for (const label of ["Main", "Savings"]) {
    await inspector.getByLabel("New wallet label").fill(label);
    await inspector.getByRole("button", { name: "New wallet" }).click();
    await expect(inspector.getByLabel(`Balance of ${label}`)).toBeVisible();
  }
  await inspector.getByRole("button", { name: "Add 10 ETH (fork)" }).first().click();
  await expect(inspector.getByLabel("Balance of Main")).toHaveText("10 ETH");

  // 5. Run it on the local chain.
  await page.getByRole("radio", { name: /Fork/ }).click();
  await choose();
  await page.getByRole("button", { name: "Run on Base fork", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Send 0.25 ETH");
  await shot(page, "tutorial-3-confirm");
  await dialog.getByRole("button", { name: "Approve and send" }).click();
  await expect(editor.console).toContainText("✓ confirmed");
  await expect(editor.console).toContainText("■ Finished");
  await expect(inspector.getByLabel("Balance of Savings")).toHaveText("0.25 ETH");
  expect(editor.problems).toEqual([]);
});

test("the social preview", async ({ browser }) => {
  // 1280 × 640: the size GitHub asks for, and at most 1 MB.
  const context = await browser.newContext({
    viewport: { width: 1280, height: 640 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const data = (path: string, type: string): string =>
    `data:${type};base64,${readFileSync(path).toString("base64")}`;
  await page.setContent(`
    <body style="margin:0;width:1280px;height:640px;overflow:hidden;background:#16171a;position:relative;
      font-family:'IBM Plex Sans',system-ui,sans-serif;color:#e6e7ea">
      <img src="${data(image("editor"), "image/png")}" style="position:absolute;left:520px;top:72px;
        width:1000px;border-radius:12px;box-shadow:0 0 0 1px #34353b,0 24px 80px #000a">
      <div style="position:absolute;inset:0;background:linear-gradient(90deg,#16171a 38%,#16171a00 62%)"></div>
      <div style="position:absolute;left:72px;top:150px;width:430px">
        <img src="${data("docs/assets/logo-dark.svg", "image/svg+xml")}" height="112" style="margin-left:-20px">
        <p style="font-size:30px;line-height:1.25;white-space:nowrap;font-weight:600;margin:28px 0 20px">
          Wallet automations you can see</p>
        <p style="font-size:21px;line-height:1.45;color:#9a9ca3;margin:0">
          A local, visual editor for Ethereum networks and Solana. Your keys stay on your computer.</p>
      </div>
    </body>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: image("social-preview") });
  await context.close();
});
