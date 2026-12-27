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

// Its runner has mainnet on, and RPC addresses where nothing listens: nothing here can reach a real
// chain, and sending is locked in the code as well.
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

  // Mainnet: opting in needs a phrase, and a password of its own.
  await inspector.getByRole("radio", { name: "Mainnet" }).click();
  await expect(inspector).toContainText("Create your mainnet vault");
  const create = inspector.getByRole("button", { name: "Create mainnet vault" });
  await inspector.getByLabel("Password", { exact: true }).fill(VAULT_PASSWORD);
  await inspector.getByLabel("Repeat the password").fill(VAULT_PASSWORD);
  await expect(create).toBeDisabled();
  await inspector.getByLabel(/to confirm$/).fill("create mainnet vault");
  await create.click();
  await expect(inspector.getByRole("alert")).toContainText("opens your development vault");
  await shot("01-create-vault");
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
  await expect(inspector.getByLabel("ETH limit")).toContainText("0.01 per transaction");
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

  // The run starts, says where it is on every line, and stops at the lock: nothing is signed.
  await page.getByRole("button", { name: "Run on Base mainnet" }).click();
  await expect(editor.console).toContainText("[Base · MAINNET]");
  await expect(editor.console).toContainText(/locked/i);
  await inspector.getByRole("tab", { name: "History" }).click();
  await expect(inspector.getByRole("list", { name: "Runs" })).toContainText("Base · MAINNET");
  await expect(inspector.getByRole("region", { name: "Transactions" })).toHaveCount(0);
  await shot("04-run-refused");

  // The dialog, with a made-up question: the lock means no real one can be asked yet.
  await page.route("**/api/v1/confirmations", (route) =>
    route.fulfill({
      json: {
        confirmations: [
          {
            id: "made-up",
            title: "Swap 0.005 ETH for USDC",
            lines: [
              ["Network", "Base"],
              ["From", "Real (0x1111111111111111111111111111111111111111)"],
              ["You get at least", "7.1 USDC"],
              ["Network fee (at most)", "0.00001 ETH"],
            ],
            digest: "00",
            chain: "base",
            typeNetwork: "base",
            stepUp: "0.005 ETH is above 0.002 ETH.",
            createdAt: 0,
          },
        ],
      },
    }),
  );
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "Mainnet: Swap 0.005 ETH for USDC" });
  await expect(dialog).toContainText("Base · MAINNET");
  await dialog.getByLabel("Mainnet vault password").fill("not sent anywhere");
  await expect(dialog.getByRole("button", { name: "Approve and send" })).toBeDisabled();
  await dialog.getByLabel(/Type “base”/).fill("base");
  await expect(dialog.getByRole("button", { name: "Approve and send" })).toBeEnabled();
  await shot("05-dialog");
});
