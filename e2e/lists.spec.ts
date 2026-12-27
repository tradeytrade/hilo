import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

test("a wallet list goes through For Each, in parallel, with its progress shown", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.open();
  await editor.menu("New script");
  const start = await editor.dragBlock("On Run", 60, 60);
  const wallets = await editor.dragBlock("Wallet List", 60, 220);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await inspector.getByRole("tab", { name: "Properties" }).click();
  await inspector.getByRole("combobox", { name: "Use" }).selectOption("all EVM");

  // Dropping the wire on the canvas offers the blocks that take it, already set to its type.
  const pane = await editor.canvas.boundingBox();
  await editor.pullWire(editor.output(wallets, "Wallets"), {
    x: (pane?.x ?? 0) + 420,
    y: (pane?.y ?? 0) + 120,
  });
  await page.mouse.up();
  const menu = page.getByRole("dialog", { name: "Add block" });
  await menu.getByRole("combobox").fill("For Each");
  await menu.getByRole("option", { name: /^For Each Runs/ }).click();
  const loop = editor.block("flow.forEach");
  await expect(editor.wires).toHaveCount(1);
  await editor.connect(editor.output(start, "Out"), editor.input(loop, "In"));
  await editor.header(loop, "For Each").click();
  await inspector.getByRole("combobox", { name: "Run" }).selectOption("in parallel");
  await expect(loop).toContainText("At once");

  const log = await editor.dragBlock("Log", 720, 120);
  await editor.connect(editor.output(loop, "Each"), editor.input(log, "In"));
  await log.getByRole("textbox", { name: "Message" }).fill("Hello");
  await log.getByRole("textbox", { name: "Message" }).press("Enter");
  await page.screenshot({ path: "artifacts/m7/10-lists.png" });

  await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
  await expect(editor.console).toContainText("■ Finished");
  await expect(loop.locator("[data-progress]")).toHaveText("3 of 3");
  await page.getByRole("button", { name: "#2" }).first().click();
  await expect(editor.console).not.toContainText("#3");
  await page.screenshot({ path: "artifacts/m7/11-for-each.png" });
  expect(editor.problems).toEqual([]);
});
