import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

const NAMES = ["Base", "Arbitrum", "Optimism", "Polygon", "BNB Chain"] as const;

test("a script moves between networks with its coin, and undo brings it back", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  const banner = page.getByRole("banner");
  const choose = async (name: string | RegExp): Promise<void> => {
    await banner.getByRole("button", { name: /^Network: / }).click();
    await page.getByRole("menuitemradio", { name }).click();
  };

  await banner.getByRole("button", { name: "Network: Base" }).click();
  await expect(page.getByRole("menuitemradio")).toHaveCount(7);
  await page.screenshot({ path: "artifacts/m8/01-networks.png" });
  await page.keyboard.press("Escape");

  // On every network a template uses its coin and stablecoin, and simulates to the end.
  for (const name of NAMES) {
    if (name !== "Base") {
      await choose(name);
    }
    await expect(banner.getByRole("button", { name: `Network: ${name}` })).toBeVisible();
    await editor.menu(/^Safe Buy with Check ?Every/);
    await expect(banner.getByRole("button", { name: `Network: ${name}` })).toBeVisible();
    await editor.menu(/^Weekly DCA ?Every/);
    await expect(page.locator("[data-issue]")).toHaveCount(0);
    await page.getByRole("button", { name: "Clear" }).click();
    await banner.getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(editor.console).toContainText(
      name === "Polygon"
        ? /Swap [\d.]+ POL for [\d.]+ USDC/
        : name === "BNB Chain"
          ? /Swap [\d.]+ BNB for [\d.]+ USDT/
          : /Swap [\d.]+ ETH for [\d.]+ USDC/,
    );
    await expect(editor.console).toContainText("■ Finished");
  }
  await page.keyboard.press("f");
  await page.waitForTimeout(300); // framing is animated
  await page.screenshot({ path: "artifacts/m8/02-weekly-dca-bnb.png" });

  // With the keyboard alone, and back with one undo.
  await banner.getByRole("button", { name: /^Network: / }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(banner.getByRole("button", { name: "Network: Base" })).toBeVisible();
  await expect(page.locator("[data-issue]")).toHaveCount(0);
  await banner.getByRole("button", { name: "Undo" }).click();
  await expect(banner.getByRole("button", { name: "Network: BNB Chain" })).toBeVisible();
  expect(editor.problems).toEqual([]);
});

test("the mode names the network, marks stopped forks and blocks what cannot run", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  const banner = page.getByRole("banner");

  await page.getByRole("radio", { name: /Fork/ }).click();
  await banner.getByRole("button", { name: "Network: Base fork" }).click();
  // The E2E runner has one local chain, in the place of Base's fork.
  await expect(page.getByRole("menuitemradio", { name: "Base fork", exact: true })).toBeVisible();
  await expect(
    page.getByRole("menuitemradio", {
      name: /^Arbitrum fork ?Not running\. Start it with pnpm fork arbitrum$/,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitemradio", { name: /Ethereum has no local fork in Hilo/ }),
  ).toBeDisabled();
  await page.screenshot({ path: "artifacts/m8/03-forks.png" });
  await page.keyboard.press("Escape");

  // Amoy has no exchange: templates that swap say so, the others stay available.
  await page.getByRole("radio", { name: /Testnet/ }).click();
  await banner.getByRole("button", { name: /^Network: / }).click();
  await page.getByRole("menuitemradio", { name: "Polygon Amoy" }).click();
  await banner.getByRole("button", { name: "Script menu" }).click();
  await expect(page.getByRole("menuitem", { name: /^Weekly DCA ?It swaps/ })).toBeDisabled();
  await page.screenshot({ path: "artifacts/m8/04-amoy-templates.png" });
  await page.keyboard.press("Escape");

  // A token Hilo cannot translate is an error on its block, with what to do.
  await page.getByLabel("Import script file").setInputFiles({
    name: "token.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        id: "scr_token",
        name: "Own token",
        settings: { chainDefault: "anvil-base-fork" },
        nodes: [
          {
            id: "t",
            type: "data.token",
            position: { x: 0, y: 0 },
            config: { address: `0x${"12".repeat(20)}` },
          },
        ],
        edges: [],
      }),
    ),
  });
  await expect(editor.nodes).toHaveCount(1);
  await banner.getByRole("button", { name: /^Network: / }).click();
  await page.getByRole("menuitemradio", { name: "Arbitrum Sepolia" }).click();
  await expect(page.locator("[data-issue]")).toHaveCount(1);
  await editor.block("data.token").click();
  await expect(
    page.getByText("this token is on Base. Paste its address on Arbitrum.").first(),
  ).toBeVisible();

  // Nothing overlaps in a small window, with the longest name.
  await banner.getByRole("button", { name: /^Network: / }).click();
  await page.getByRole("menuitemradio", { name: "BNB Chain Testnet" }).click();
  for (const [width, height] of [
    [1510, 800],
    [1440, 800],
    [1410, 800],
    [1280, 720],
    [1310, 720],
    [1024, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    const bar = await banner.evaluate((header) => ({
      overflow: header.scrollWidth - header.clientWidth,
      tallest: Math.max(
        ...[...header.querySelectorAll("button")].map((button) => button.scrollHeight),
      ),
    }));
    expect(bar.overflow, `top bar at ${String(width)} px`).toBeLessThanOrEqual(0);
    expect(bar.tallest, `a wrapped button at ${String(width)} px`).toBeLessThanOrEqual(34);
    await page.screenshot({ path: `artifacts/m8/05-top-bar-${String(width)}.png` });
  }
  expect(editor.problems).toEqual([]);
});
