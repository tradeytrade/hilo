import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { VAULT_PASSWORD, mainnetLink } from "./runner-data";

/** The vaults must not share a password. This one opens a throwaway vault in a temporary folder. */
const MAINNET_PASSWORD = "another e2e password 4471";

/** Creates a vault in the section on screen, and passes its backup check. */
async function createVault(page: Page, password: string, submit: string): Promise<void> {
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByLabel("Password", { exact: true }).fill(password);
  await inspector.getByLabel("Repeat the password").fill(password);
  await inspector.getByRole("button", { name: submit }).click();
  const items = page.getByRole("list", { name: "Recovery words" }).getByRole("listitem");
  await expect(items).toHaveCount(24);
  const words = (await items.allTextContents()).map((item) => item.replace(/^\d+\.\s*/, "").trim());
  await inspector.getByRole("button", { name: "I wrote them down" }).click();
  for (const input of await page.getByRole("textbox", { name: /^Word \d+$/ }).all()) {
    const position = Number((await input.getAttribute("aria-label"))?.replace("Word ", ""));
    await input.fill(words[position - 1] ?? "");
  }
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(inspector.getByLabel("New wallet label")).toBeVisible();
}

// Its runner has RPC addresses where nothing listens: nothing here can reach a real chain.
test("mainnet: its own vault, marked everywhere, and nothing is sent", async ({ page }) => {
  test.setTimeout(120_000);
  const editor = new EditorPage(page);
  await editor.open(mainnetLink());
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const band = page.getByRole("region", { name: "Mainnet" });
  const shot = (name: string) => page.screenshot({ path: `artifacts/track2/mainnet-${name}.png` });
  await expect(band).toHaveCount(0);

  // The development vault first, as anyone would have.
  await inspector.getByRole("tab", { name: "Wallets" }).click();
  await createVault(page, VAULT_PASSWORD, "Create vault");
  await inspector.getByLabel("New wallet label").fill("Play");
  await inspector.getByRole("button", { name: "New wallet" }).click();
  await expect(inspector.getByRole("list", { name: "Wallets" })).toContainText("0x");
  await expect(band).toHaveCount(0);

  // Mainnet: turned on in Settings, with one notice.
  await expect(inspector.getByRole("radio", { name: "Mainnet" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Mainnet" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("switch", { name: "Mainnet" }).click();
  await expect(settings).toContainText("Mainnet moves real money");
  await shot("00-settings");
  await settings.getByRole("button", { name: "Turn on mainnet" }).click();
  await expect(settings).toContainText("Need an RPC");
  await settings.getByRole("button", { name: "Create your mainnet vault" }).click();

  // Its vault has a password of its own, and limits to choose.
  await expect(inspector).toContainText("Create your mainnet vault");
  const create = inspector.getByRole("button", { name: "Create mainnet vault" });
  await inspector.getByLabel("Password", { exact: true }).fill(VAULT_PASSWORD);
  await inspector.getByLabel("Repeat the password").fill(VAULT_PASSWORD);
  await create.click();
  await expect(inspector.getByRole("alert")).toContainText("opens your development vault");
  await shot("01-create-vault");
  await inspector.getByRole("radio", { name: "Normal" }).check();
  await createVault(page, MAINNET_PASSWORD, "Create mainnet vault");
  await expect(band).toContainText("MAINNET · real money");
  await expect(band).toContainText("The mainnet vault is unlocked");
  await expect(page).toHaveTitle(/^● MAINNET/);
  for (const label of ["Real", "Savings"]) {
    await inspector.getByLabel("New wallet label").fill(label);
    await inspector.getByRole("button", { name: "New wallet" }).click();
    await expect(inspector.getByRole("list", { name: "Wallets" })).toContainText("0x");
  }
  await expect(inspector.getByRole("list", { name: "Wallets" }).getByRole("listitem")).toHaveCount(
    2,
  );
  await expect(inspector.getByLabel("ETH limit")).toContainText("0.1 per transaction");
  await shot("02-wallets");

  // Mainnet mode: a network without its own RPC says so and cannot be chosen.
  await page.getByRole("radio", { name: "Mainnet" }).first().click();
  await page.getByRole("button", { name: /^Network: / }).click();
  await expect(page.getByRole("menuitemradio", { name: /Arbitrum/ })).toContainText(
    "needs ARBITRUM_RPC_URL in .env",
  );
  await shot("03-networks");
  await page.keyboard.press("Escape");

  // Blocks pick from the mainnet wallets only.
  await page.getByLabel("Import script file").setInputFiles({
    name: "pay.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        id: "scr_pay_mainnet",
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
  const from = transfer.getByRole("combobox", { name: "From" });
  await expect(from.getByRole("option")).toHaveText(["—", "Real · mainnet", "Savings · mainnet"]);
  await from.selectOption("Real · mainnet");
  await transfer.getByRole("combobox", { name: "To", exact: true }).selectOption({ index: 2 });
  await transfer.getByRole("textbox", { name: "Amount" }).fill("0.001");
  await transfer.getByRole("textbox", { name: "Amount" }).press("Enter");

  // The run starts, says where it is on every line, and stops: its RPC leads nowhere.
  await page.getByRole("button", { name: "Run on Base mainnet" }).click();
  await expect(editor.console).toContainText("[Base · MAINNET]");
  await expect(editor.console).toContainText(/Cannot reach the RPC for Base/);
  await inspector.getByRole("tab", { name: "History" }).click();
  await expect(inspector.getByRole("list", { name: "Runs" })).toContainText("Base · MAINNET");
  await expect(inspector.getByRole("region", { name: "Transactions" })).toHaveCount(0);
  await shot("04-run-failed");

  // The dialog, with a made-up question: no transaction gets that far without a chain.
  await page.route("**/api/v1/confirmations", (route) =>
    route.fulfill({
      json: {
        confirmations: [
          {
            id: "made-up",
            title: "Swap 0.5 ETH for USDC",
            lines: [
              ["Network", "Base"],
              ["From", "Real (0x1111111111111111111111111111111111111111)"],
              ["You get at least", "710 USDC"],
              ["Network fee (at most)", "0.00001 ETH"],
            ],
            digest: "00",
            chain: "base",
            stepUp: "0.5 ETH is above your limit per transaction.",
            createdAt: 0,
          },
        ],
      },
    }),
  );
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "Swap 0.5 ETH for USDC" });
  await expect(dialog).toContainText("Base · MAINNET");
  await expect(dialog.getByRole("button", { name: "Approve and send" })).toBeDisabled();
  await dialog.getByLabel("Mainnet vault password").fill("not sent anywhere");
  await expect(dialog.getByRole("button", { name: "Approve and send" })).toBeEnabled();
  await shot("05-dialog");

  // Turning mainnet off locks its vault and leaves Mainnet mode.
  await page.unroute("**/api/v1/confirmations");
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await settings.getByRole("switch", { name: "Mainnet" }).click();
  await page.keyboard.press("Escape");
  await expect(band).toHaveCount(0);
  await expect(inspector.getByRole("radio", { name: "Mainnet" })).toHaveCount(0);
});
