import { expect, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { VAULT_PASSWORD as PASSWORD, testSession } from "./runner-data";
import { test } from "./test";

async function wordsOnScreen(page: Page): Promise<string[]> {
  await expect(
    page.getByRole("list", { name: "Recovery words" }).getByRole("listitem"),
  ).toHaveCount(24);
  const items = await page
    .getByRole("list", { name: "Recovery words" })
    .getByRole("listitem")
    .allTextContents();
  return items.map((item) => item.replace(/^\d+\.\s*/, "").trim());
}

/** Answers the backup check with the given words. */
async function answerCheck(page: Page, words: readonly string[], wrong = false): Promise<void> {
  const inputs = page.getByRole("textbox", { name: /^Word \d+$/ });
  for (const input of await inputs.all()) {
    const position = Number((await input.getAttribute("aria-label"))?.replace("Word ", ""));
    await input.fill(wrong ? "zoo" : (words[position - 1] ?? ""));
  }
  await page.getByRole("button", { name: "Verify" }).click();
}

/** Everything the page keeps: local and session storage, and every IndexedDB record. */
async function browserStorage(
  page: Page,
): Promise<{ local: string; session: string; idb: string }> {
  return page.evaluate(async () => {
    const dump = (storage: Storage): string =>
      JSON.stringify(Object.fromEntries(Object.entries(storage)));
    const records: unknown[] = [];
    for (const { name } of await indexedDB.databases()) {
      if (name === undefined) {
        continue;
      }
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error(`Cannot open ${name}`));
        };
      });
      for (const store of db.objectStoreNames) {
        const all = db.transaction(store).objectStore(store).getAll();
        records.push(
          await new Promise((resolve) => {
            all.onsuccess = () => {
              resolve(all.result);
            };
          }),
        );
      }
      db.close();
    }
    return {
      local: dump(localStorage),
      session: dump(sessionStorage),
      idb: JSON.stringify(records),
    };
  });
}

/** Any three words in a row, the way the leak tests look for them. */
function containsWords(text: string, words: readonly string[]): boolean {
  return words.slice(0, -2).some((_, i) => text.includes(words.slice(i, i + 3).join(" ")));
}

test.describe.configure({ mode: "serial" });

test("create the vault, back it up, use the wallets", async ({ page }) => {
  test.setTimeout(120_000);
  const editor = new EditorPage(page);
  await editor.open();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Wallets" }).click();
  await expect(inspector).toContainText("Create your development vault");

  // A password is asked for twice, and must be long.
  await inspector.getByLabel("Password", { exact: true }).fill("short");
  await expect(inspector).toContainText("At least 12 characters.");
  await inspector.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await inspector.getByLabel("Repeat the password").fill(`${PASSWORD}!`);
  await expect(inspector).toContainText("The passwords do not match.");
  await expect(inspector.getByRole("button", { name: "Create vault" })).toBeDisabled();
  await inspector.getByLabel("Repeat the password").fill(PASSWORD);
  await inspector.getByRole("button", { name: "Create vault" }).click();

  // The words, shown once.
  await expect(
    page.getByRole("list", { name: "Recovery words" }).getByRole("listitem"),
  ).toHaveCount(24);
  const words = await wordsOnScreen(page);
  await editor.shot("../m4/01-backup-words");
  await inspector.getByRole("button", { name: "I wrote them down" }).click();
  await expect(page.getByRole("list", { name: "Recovery words" })).toHaveCount(0);

  // Wrong words are refused; the right ones open the wallets.
  await answerCheck(page, words, true);
  await expect(inspector.getByRole("alert")).toContainText("Some words do not match");
  await editor.shot("../m4/02-backup-check-refused");
  await answerCheck(page, words);
  await expect(inspector).toContainText("No wallets yet");

  // What the browser keeps: no words anywhere, and the session only in this tab's session storage.
  // The one-time code is gone from the address bar; only the session it became is kept.
  expect(page.url()).not.toContain("code");
  expect(containsWords(await page.content(), words)).toBe(false);
  const stored = await browserStorage(page);
  const session = /[0-9a-f]{32}\.[0-9a-f]{64}/.exec(stored.session)?.[0] ?? "missing";
  expect(session).not.toBe("missing");
  for (const place of [stored.local, stored.idb]) {
    expect(place).not.toContain(session.slice(33));
    // Nor any code or long-lived token.
    expect(place).not.toMatch(/[0-9a-f]{64}/);
    expect(containsWords(place, words)).toBe(false);
  }
  expect(containsWords(stored.session, words)).toBe(false);

  // Two wallets, funded on the local chain.
  const list = inspector.getByRole("list", { name: "Wallets" });
  for (const [i, label] of ["Main", "Savings"].entries()) {
    await inspector.getByLabel("New wallet label").fill(label);
    await inspector.getByRole("button", { name: "New wallet" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(i + 1);
  }
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await list.getByRole("button", { name: "Add 10 ETH (fork)" }).first().click();
  await expect(inspector.getByLabel("Balance of Main")).toHaveText("10 ETH");
  await expect(inspector.getByLabel("Balance of Savings")).toHaveText("0 ETH");
  await editor.shot("../m4/03-wallets-funded");

  // Locking closes them; a wrong password is refused cleanly.
  await inspector.getByRole("button", { name: "Lock the vault" }).click();
  await expect(inspector).toContainText("The vault is locked");
  await inspector.getByLabel("Password", { exact: true }).fill("not the password");
  await inspector.getByRole("button", { name: "Unlock" }).click();
  await expect(inspector.getByRole("alert")).toHaveText("Wrong password.");
  await editor.shot("../m4/04-wrong-password");
  await inspector.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await inspector.getByRole("button", { name: "Unlock" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(2);

  // The words come back only with the password.
  await inspector.getByRole("button", { name: "Show backup words" }).click();
  await inspector.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await inspector.getByRole("button", { name: "Show words" }).click();
  expect(await wordsOnScreen(page)).toEqual(words);
  await inspector.getByRole("button", { name: "I wrote them down" }).click();
  await answerCheck(page, words);
  await expect(list.getByRole("listitem")).toHaveCount(2);
});

test("run a script in the runner against the local chain", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  const token = await testSession();
  const { wallets } = (await (
    await page.request.get("/api/v1/wallets", { headers: { authorization: `Bearer ${token}` } })
  ).json()) as { wallets: { id: string; label: string; address: string }[] };
  const main = wallets.find((wallet) => wallet.label === "Main");
  expect(main).toBeDefined();

  const script = {
    schemaVersion: 1,
    id: "scr_balance",
    name: "Balance check",
    settings: {},
    nodes: [
      { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
      {
        id: "b",
        type: "wallet.getBalance",
        position: { x: 0, y: 160 },
        literals: { wallet: main },
      },
      { id: "l", type: "output.log", position: { x: 300, y: 0 } },
    ],
    edges: [
      { id: "e1", from: { node: "s", pin: "exec" }, to: { node: "l", pin: "exec" } },
      { id: "e2", from: { node: "b", pin: "balance" }, to: { node: "l", pin: "message" } },
    ],
  };
  await page.getByLabel("Import script file").setInputFiles({
    name: "balance.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(script)),
  });
  await expect(editor.nodes).toHaveCount(3);
  await page.getByRole("radio", { name: /Fork/ }).click();
  await page.getByRole("button", { name: "Run on Base fork", exact: true }).click();
  await expect(editor.console).toContainText("■ Finished");
  await expect(editor.console).toContainText("10 ETH");
  await expect(editor.console).toContainText(
    "▶ Fork run in the runner, on the local Base fork, started by On Run",
  );
  await expect(editor.block("output.log").getByRole("status")).toHaveAccessibleName("Done");
  await editor.shot("../m4/05-fork-run");
  // The runner keeps its runs: History still lists it after a reload.
  await page.reload();
  await expect(editor.console).toContainText("Runner online");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "History" }).click();
  await expect(
    inspector.getByRole("list", { name: "Runs" }).getByRole("listitem").first(),
  ).toContainText(/Balance check\s*Finished/);
  expect(editor.problems).toEqual([]);
});

test("send ETH between wallets: confirm, step up above the limit, see it in the history", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const token = await testSession();
  const { wallets } = (await (
    await page.request.get("/api/v1/wallets", { headers: { authorization: `Bearer ${token}` } })
  ).json()) as { wallets: { id: string; label: string; address: string }[] };
  const main = wallets.find((wallet) => wallet.label === "Main");
  const savings = wallets.find((wallet) => wallet.label === "Savings");
  expect(main).toBeDefined();
  expect(savings).toBeDefined();
  const eth = { chainId: 31337, address: "native", symbol: "ETH", decimals: 18 };
  const transfer = (name: string, raw: string) => ({
    schemaVersion: 1,
    id: `scr_${name}`,
    name,
    settings: {},
    nodes: [
      { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
      {
        id: "t",
        type: "action.transfer",
        position: { x: 300, y: 0 },
        literals: {
          from: main,
          to: savings,
          amount: { raw, decimals: 18, token: eth },
        },
      },
    ],
    edges: [{ id: "e1", from: { node: "s", pin: "exec" }, to: { node: "t", pin: "exec" } }],
  });
  const dialog = page.getByRole("dialog");
  const run = async (name: string, raw: string): Promise<void> => {
    await page.getByLabel("Import script file").setInputFiles({
      name: `${name}.json`,
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(transfer(name, raw))),
    });
    await expect(editor.nodes).toHaveCount(2);
    await page.getByRole("radio", { name: /Fork/ }).click();
    await page.getByRole("button", { name: "Run on Base fork", exact: true }).click();
  };

  // Within the limit: one click, after reading exactly what will be signed.
  await run("Pay savings", "250000000000000000");
  await expect(dialog).toContainText("Send 0.25 ETH");
  await expect(dialog).toContainText(savings?.address ?? "missing");
  await expect(dialog).toContainText("Simulation");
  await expect(dialog.getByLabel("Vault password")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await editor.shot("../m5/01-confirm");
  await dialog.getByRole("button", { name: "Approve and send" }).click();
  await expect(editor.console).toContainText("✓ confirmed");
  await expect(editor.console).toContainText("■ Finished");

  // Above the 1 ETH limit: the vault password is needed too.
  await run("Big payment", "2000000000000000000");
  await expect(dialog).toContainText("above your limit per transaction");
  const approve = dialog.getByRole("button", { name: "Approve and send" });
  await expect(approve).toBeDisabled();
  await dialog.getByLabel("Vault password").fill("not the password");
  await approve.click();
  await expect(dialog.getByRole("alert")).toContainText("Wrong password");
  await editor.shot("../m5/02-step-up");
  await dialog.getByLabel("Vault password").fill(PASSWORD);
  await approve.click();
  await expect(dialog).toHaveCount(0);
  await expect(editor.console).toContainText("■ Finished");

  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "History" }).click();
  const transactions = inspector.getByRole("region", { name: "Transactions" });
  await expect(transactions.getByRole("listitem")).toHaveCount(2);
  await expect(transactions).toContainText("Send 2 ETH");
  await expect(transactions).toContainText("Send 0.25 ETH");
  await expect(transactions.getByText("Confirmed")).toHaveCount(2);
  await editor.shot("../m5/03-history");

  await inspector.getByRole("tab", { name: "Wallets" }).click();
  await expect(inspector.getByLabel("Balance of Savings")).toHaveText("2.25 ETH");
  const limits = inspector.getByRole("region", { name: "Spending limits" });
  await expect(limits).toContainText("1 per transaction · 5 per 24 h");
  // What was sent, and the network fees on top.
  await expect(limits).toContainText(/spent 2\.250\d+ of 5 in the last 24 h/);
  await editor.shot("../m5/04-limits");

  // A limit set, then removed: ETH goes back to the default.
  await limits.getByRole("button", { name: "Change a limit" }).click();
  const change = limits.getByRole("form", { name: "Change a limit" });
  await change.getByLabel("Per transaction").fill("0.5");
  await change.getByLabel("Per 24 hours").fill("3");
  await change.getByLabel("Vault password").fill(PASSWORD);
  await change.getByRole("button", { name: "Save limit" }).click();
  await expect(limits).toContainText("0.5 per transaction · 3 per 24 h");
  await expect(limits).not.toContainText("(default)");
  await limits.getByRole("button", { name: "Remove the ETH limit" }).click();
  const removal = limits.getByRole("form", { name: "Remove the ETH limit" });
  await expect(removal).toContainText("goes back to the default");
  await removal.getByLabel("Vault password").fill(PASSWORD);
  await removal.getByRole("button", { name: "Remove limit" }).click();
  await expect(limits).toContainText("ETH (default)");
  await expect(limits).toContainText("1 per transaction · 5 per 24 h");
  // Only the deliberately wrong password, which the browser logs as a refused request.
  expect(editor.problems).toEqual([
    "Failed to load resource: the server responded with a status of 401 (Unauthorized)",
  ]);
});

test("a wallet a run creates shows up with the money sent to it, without a reload", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const token = await testSession();
  const { wallets } = (await (
    await page.request.get("/api/v1/wallets", { headers: { authorization: `Bearer ${token}` } })
  ).json()) as { wallets: { id: string; label: string }[] };
  const eth = { chainId: 31337, address: "native", symbol: "ETH", decimals: 18 };
  const script = {
    schemaVersion: 1,
    id: "scr_create",
    name: "Create and fund",
    settings: {},
    nodes: [
      { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
      {
        id: "c",
        type: "wallet.create",
        position: { x: 300, y: 0 },
        literals: { label: "Rainy day" },
      },
      {
        id: "t",
        type: "action.transfer",
        position: { x: 600, y: 0 },
        literals: {
          from: wallets.find((wallet) => wallet.label === "Main"),
          amount: { raw: "100000000000000000", decimals: 18, token: eth },
        },
      },
    ],
    edges: [
      { id: "e1", from: { node: "s", pin: "exec" }, to: { node: "c", pin: "exec" } },
      { id: "e2", from: { node: "c", pin: "exec" }, to: { node: "t", pin: "exec" } },
      { id: "e3", from: { node: "c", pin: "wallet" }, to: { node: "t", pin: "to" } },
    ],
  };
  await page.getByLabel("Import script file").setInputFiles({
    name: "create.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(script)),
  });
  await page.getByRole("radio", { name: /Fork/ }).click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Wallets" }).click();
  // Each run makes another wallet; a repeated label gets a number.
  for (const label of ["Rainy day", "Rainy day 2"]) {
    await page.getByRole("button", { name: "Run on Base fork", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Send 0.1 ETH");
    await dialog.getByRole("button", { name: "Approve and send" }).click();
    await expect(editor.console).toContainText(`Created "${label}"`);
    await expect(inspector.getByLabel(`Balance of ${label}`, { exact: true })).toHaveText(
      "0.1 ETH",
    );
  }
  await editor.shot("../m7/created-wallets");
  expect(editor.problems).toEqual([]);
});

test("removing a wallet shows every network's result, and keeps one with dust", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const token = await testSession();
  await page.request.post("/api/v1/wallets", {
    headers: { authorization: `Bearer ${token}` },
    data: { label: "Throwaway" },
  });
  // The real check reads public testnets and mainnets; here the runner's answer is fixed.
  const network = (name: string, more: Record<string, unknown> = {}) => ({
    chain: name,
    name,
    version: "testnet",
    state: "empty",
    holdings: [],
    ...more,
  });
  await page.route("**/api/v1/wallets/*/removal/check", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const walletId = /wallets\/([^/]+)\/removal/.exec(route.request().url())?.[1];
    await route.fulfill({
      json: {
        walletId,
        blockers: [],
        removable: false,
        reason: "Throwaway still holds 0.000001 POL on Polygon Amoy. Move it out first.",
        note: "EVM networks cannot list every token an address holds: Hilo checked the coin, its stablecoins and wrapped coins, and every token this wallet traded in Hilo. Tokens it never saw cannot be detected.",
        check: {
          checkedAt: Date.now(),
          empty: false,
          networks: [
            network("Base Sepolia"),
            network("Arbitrum Sepolia"),
            network("OP Sepolia"),
            network("Polygon Amoy", { state: "holds", holdings: ["0.000001 POL"] }),
            network("BNB Chain Testnet"),
            network("Sepolia"),
            network("Base", { version: "mainnet" }),
            network("Arbitrum One", { version: "mainnet" }),
            network("OP Mainnet", { version: "mainnet" }),
            network("Polygon", { version: "mainnet" }),
            network("BNB Chain", {
              version: "mainnet",
              state: "unchecked",
              problem: "The RPC for BNB Chain is limiting requests. Wait a minute.",
            }),
            network("Ethereum", { version: "mainnet" }),
          ],
        },
      },
    });
  });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Wallets" }).click();
  await inspector.getByRole("button", { name: "Remove Throwaway" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove Throwaway from Hilo?" });
  await expect(dialog.getByText("Checking every network…")).toBeVisible();
  const loading = await dialog.boundingBox();
  await expect(dialog.getByRole("status")).toContainText("still holds 0.000001 POL");
  // The dialog is anchored at its top: whatever arrives, it grows downward and never jumps.
  const done = await dialog.boundingBox();
  expect(Math.abs((done?.y ?? 0) - (loading?.y ?? 0))).toBeLessThan(1);
  await expect(dialog.getByRole("button", { name: "Remove wallet" })).toBeDisabled();
  await page.screenshot({ path: "artifacts/m8/remove-wallet-dialog.png" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // The panel remembers the check: Remove is off and says why.
  const remove = inspector.getByRole("button", { name: "Remove Throwaway" });
  await expect(remove).toHaveAttribute("aria-disabled", "true");
  await expect(remove).toHaveAttribute("title", /still holds 0\.000001 POL/);
  expect(editor.problems).toEqual([]);
});

test("the kill switch stops a run at once, and only the vault password resets it", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const script = {
    schemaVersion: 1,
    id: "scr_kill",
    name: "Long wait",
    settings: {},
    nodes: [
      { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "d", type: "flow.delay", position: { x: 300, y: 0 }, literals: { seconds: 600 } },
      { id: "l", type: "output.log", position: { x: 600, y: 0 }, literals: { message: "late" } },
    ],
    edges: [
      { id: "e1", from: { node: "s", pin: "exec" }, to: { node: "d", pin: "exec" } },
      { id: "e2", from: { node: "d", pin: "exec" }, to: { node: "l", pin: "exec" } },
    ],
  };
  await page.getByLabel("Import script file").setInputFiles({
    name: "kill.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(script)),
  });
  await page.getByRole("radio", { name: /Fork/ }).click();
  const banner = page.getByRole("banner");
  const run = banner.getByRole("button", { name: "Run on Base fork", exact: true });
  await run.click();
  await expect(editor.block("flow.delay").getByRole("status")).toHaveAccessibleName("Running");

  // One click, no question.
  await banner.getByRole("button", { name: "Kill switch", exact: true }).click();
  await expect(editor.console).toContainText("■ Kill switch on");
  await expect(editor.console).not.toContainText("late");
  await expect(editor.stop).toBeDisabled();
  const on = banner.getByRole("button", { name: "Kill switch on" });
  await expect(on).toBeVisible();
  await editor.shot("../m6/03-kill-switch-on");

  // Nothing starts in the runner while it is on.
  await expect(run).toBeDisabled();
  await expect(run).toHaveAttribute("title", /kill switch is on/);

  await on.click();
  const reset = page.getByRole("dialog", { name: "Reset the kill switch" });
  await reset.getByLabel("Vault password").fill("not the password");
  await reset.getByRole("button", { name: "Reset the kill switch" }).click();
  await expect(reset.getByRole("alert")).toBeVisible();
  await expect(on).toBeVisible();
  await reset.getByLabel("Vault password").fill(PASSWORD);
  await reset.getByRole("button", { name: "Reset the kill switch" }).click();
  await expect(banner.getByRole("button", { name: "Kill switch", exact: true })).toBeVisible();
  await expect(editor.console).toContainText("Kill switch reset");
  expect(editor.problems.filter((problem) => !/status of (401|409)/.test(problem))).toEqual([]);
});

test("schedule a script: it runs on its own every minute, in the runner", async ({ page }) => {
  test.setTimeout(150_000);
  const editor = new EditorPage(page);
  await editor.open();
  const script = {
    schemaVersion: 1,
    id: "scr_tick",
    name: "Every minute",
    settings: {},
    nodes: [
      {
        id: "every",
        type: "trigger.schedule",
        position: { x: 0, y: 0 },
        config: { cron: "0 9 * * 1", timezone: "UTC" },
      },
      { id: "l", type: "output.log", position: { x: 300, y: 0 }, literals: { message: "tick" } },
    ],
    edges: [{ id: "e1", from: { node: "every", pin: "exec" }, to: { node: "l", pin: "exec" } }],
  };
  await page.getByLabel("Import script file").setInputFiles({
    name: "tick.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(script)),
  });

  // The cron editor, in words.
  await editor.block("trigger.schedule").click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Properties" }).click();
  await expect(inspector.getByLabel("Schedule in words")).toHaveText("Every Monday at 09:00 (UTC)");
  await inspector.getByRole("checkbox", { name: "Fri" }).click();
  await expect(inspector.getByLabel("Schedule in words")).toHaveText(
    "Every Monday and Friday at 09:00 (UTC)",
  );
  await page.screenshot({ path: "artifacts/m6/04-cron-editor.png" });
  await inspector.getByRole("combobox", { name: "Repeat" }).selectOption("minutes");
  await inspector.getByRole("combobox", { name: "Minutes" }).selectOption("1");
  await expect(inspector.getByLabel("Schedule in words")).toHaveText("Every minute (UTC)");

  await inspector.getByRole("tab", { name: "Schedules" }).click();
  const form = inspector.getByRole("form", { name: "Schedule this script" });
  await form.getByLabel("Vault password").fill(PASSWORD);
  await form.getByRole("button", { name: "Schedule it" }).click();
  const card = inspector.getByRole("listitem", { name: "Schedule of Every minute" });
  await expect(card.getByRole("status")).toHaveText("Active");
  await expect(card).toContainText("Every minute (UTC)");
  await expect(card).toContainText("Base fork");

  // The runner starts it on the next minute, on its own; the console names it and where it ran.
  await expect(editor.console).toContainText("⏱ Every minute (scheduled)", { timeout: 80_000 });
  await expect(editor.console).toContainText("⏱ Every minute: tick");
  await expect(card).toContainText("Last run", { timeout: 15_000 });
  await page.screenshot({ path: "artifacts/m6/05-schedules.png" });

  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByRole("status")).toHaveText("Paused");
  await expect(card).toContainText("Paused in the editor.");
  // Resuming goes on with the same grant.
  await card.getByLabel("Vault password").fill(PASSWORD);
  await card.getByRole("button", { name: "Resume" }).click();
  await expect(card.getByRole("status")).toHaveText("Active");
  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByRole("status")).toHaveText("Paused");
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(inspector.getByText("Nothing is scheduled.")).toBeVisible();
  expect(editor.problems).toEqual([]);
});

test("auto-signing: a rule signs what it covers without asking, and asks above it", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const token = await testSession();
  const { wallets } = (await (
    await page.request.get("/api/v1/wallets", { headers: { authorization: `Bearer ${token}` } })
  ).json()) as { wallets: { id: string; label: string; address: string }[] };
  const [main, savings] = ["Main", "Savings"].map((label) =>
    wallets.find((wallet) => wallet.label === label),
  );
  const send = async (name: string, raw: string): Promise<void> => {
    const amount = {
      raw,
      decimals: 18,
      token: { chainId: 31337, address: "native", symbol: "ETH", decimals: 18 },
    };
    const script = {
      schemaVersion: 1,
      id: "scr_rule",
      name,
      settings: {},
      nodes: [
        { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
        {
          id: "t",
          type: "action.transfer",
          position: { x: 300, y: 0 },
          literals: { from: main, to: savings, amount },
        },
      ],
      edges: [{ id: "e1", from: { node: "s", pin: "exec" }, to: { node: "t", pin: "exec" } }],
    };
    await page.getByLabel("Import script file").setInputFiles({
      name: "rule.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(script)),
    });
    await expect(editor.nodes).toHaveCount(2);
    await page.getByRole("radio", { name: /Fork/ }).click();
    await page.getByRole("button", { name: "Run on Base fork", exact: true }).click();
  };

  const buying = await page.request.put("/api/v1/scripts/scr_buys", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      schemaVersion: 1,
      id: "scr_buys",
      name: "Buys USDC",
      settings: { chainDefault: "anvil-base-fork" },
      nodes: [
        {
          id: "t",
          type: "data.token",
          position: { x: 0, y: 0 },
          config: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
        },
        { id: "b", type: "action.buyToken", position: { x: 300, y: 0 } },
      ],
      edges: [{ id: "e1", from: { node: "t", pin: "token" }, to: { node: "b", pin: "token" } }],
    },
  });
  expect(buying.ok()).toBe(true);

  const badge = page.getByRole("button", { name: /^(Auto-signing|Paused): / });
  await expect(badge).toHaveCount(0);
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "Auto-signing" }).click();
  await settings.getByRole("button", { name: "New rule" }).click();
  const form = settings.getByRole("region", { name: "New rule" });
  await form.getByLabel("Name").fill("Small sends");
  await editor.shot("../track2/auto-01-form");
  // A script that buys a token brings it into the list.
  const scripts = form.getByRole("group", { name: "Scripts" });
  await scripts.getByRole("checkbox", { name: "Any script" }).uncheck();
  await scripts.getByRole("checkbox", { name: "Buys USDC" }).check();
  const bought = form.getByRole("listitem", { name: "USDC on Base fork" });
  await expect(bought.getByRole("checkbox", { name: /^Only bought/ })).toBeChecked();
  await bought.scrollIntoViewIfNeeded();
  await editor.shot("../track2/auto-05-bought");
  await scripts.getByRole("checkbox", { name: "Any script" }).check();
  await expect(bought).toHaveCount(0);
  await form.getByLabel("Password").fill(PASSWORD);
  await form.getByRole("button", { name: "Turn it on" }).click();
  const card = settings.getByRole("listitem", { name: "Small sends" });
  await expect(card).toContainText("On · ");
  await editor.shot("../track2/auto-02-rules");
  await page.keyboard.press("Escape");
  await expect(badge).toHaveAccessibleName(/^Auto-signing: 1 rule, expires in/);

  await send("Small", "5000000000000000");
  await expect(editor.console).toContainText("Matched rule: Small sends");
  await expect(editor.console).toContainText("■ Finished");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "History" }).click();
  await expect(inspector.getByRole("region", { name: "Transactions" })).toContainText(
    "Matched rule: Small sends",
  );
  await editor.shot("../track2/auto-03-signed");

  // Above the rule's 0.01 ETH per transaction: the usual dialog.
  await send("Bigger", "20000000000000000");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Send 0.02 ETH");
  await dialog.getByRole("button", { name: "Decline" }).click();
  await expect(dialog).toHaveCount(0);

  await badge.click();
  await expect(card).toContainText("Signed 1 in 24 h");
  await settings.getByRole("button", { name: "Pause all" }).click();
  const review = settings.getByRole("region", { name: "Review and resume" });
  await expect(review.getByRole("checkbox", { name: /^Small sends/ })).toBeChecked();
  await editor.shot("../track2/auto-04-paused");
  await review.getByLabel("Password").fill(PASSWORD);
  await review.getByRole("button", { name: "Resume" }).click();
  await expect(card).toContainText("On · ");
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(badge).toHaveCount(0);
  expect(editor.problems).toEqual([]);
});
