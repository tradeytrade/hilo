import { expect, type Request } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

/** On Run → Log: touches no chain, so it can run in any mode without a network. */
const SCRIPT = {
  schemaVersion: 1,
  id: "scr_where",
  name: "Where am I",
  settings: {},
  nodes: [
    { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
    {
      id: "l",
      type: "output.log",
      position: { x: 300, y: 0 },
      literals: { message: "hello from the run" },
    },
  ],
  edges: [{ id: "e1", from: { node: "s", pin: "exec" }, to: { node: "l", pin: "exec" } }],
};

const isRunStart = (request: Request): boolean =>
  request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/runs";

test("a run executes only in the selected mode, and says where", async ({ page }) => {
  const editor = new EditorPage(page);
  await editor.open();
  await page.getByLabel("Import script file").setInputFiles({
    name: "where.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(SCRIPT)),
  });
  await expect(editor.nodes).toHaveCount(2);
  const banner = page.getByRole("banner");
  const history = page.getByRole("list", { name: "Runs" });
  const tags = editor.console.locator("[data-place]");

  // Testnet: the only run button runs on Base Sepolia, in the runner; nothing simulates.
  await page.getByRole("radio", { name: /Testnet/ }).click();
  await expect(banner.getByRole("button", { name: /Simulate/ })).toHaveCount(0);
  const sent = page.waitForRequest(isRunStart);
  await banner.getByRole("button", { name: "Run on Base Sepolia", exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ mode: "testnet" });
  await expect(editor.console).toContainText("■ Finished");
  await expect(editor.console).toContainText(
    "▶ Testnet run in the runner, on Base Sepolia, started by On Run",
  );
  await expect(tags.first()).toBeVisible();
  expect(new Set(await tags.allTextContents())).toEqual(new Set(["[Base Sepolia]"]));
  await page.getByRole("tab", { name: "History" }).click();
  await expect(history.getByRole("listitem").first().locator("[data-place]")).toHaveText(
    "Base Sepolia",
  );
  await page.screenshot({ path: "artifacts/m6/01-run-place-testnet.png" });

  // Simulation: in this browser only; the runner is never asked to run anything.
  await page.getByRole("button", { name: "Clear" }).click();
  let runnerRuns = 0;
  page.on("request", (request) => {
    if (isRunStart(request)) {
      runnerRuns += 1;
    }
  });
  await page.getByRole("radio", { name: /Simulation/ }).click();
  await expect(banner.getByRole("button", { name: /^Run on/ })).toHaveCount(0);
  await banner.getByRole("button", { name: "Simulate", exact: true }).click();
  await expect(editor.console).toContainText("■ Finished");
  await expect(editor.console).toContainText("▶ Simulation in this browser");
  expect(new Set(await tags.allTextContents())).toEqual(new Set(["[Simulation]"]));
  expect(runnerRuns).toBe(0);
  await expect(history.getByRole("listitem").first().locator("[data-place]")).toHaveText(
    "Simulation",
  );
  await expect(history.getByRole("listitem").nth(1).locator("[data-place]")).toHaveText(
    "Base Sepolia",
  );
  await page.screenshot({ path: "artifacts/m6/02-run-place-history.png" });
  expect(editor.problems).toEqual([]);
});
