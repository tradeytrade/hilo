import { expect } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { test } from "./test";

test.describe("building a script", () => {
  test("drag blocks, connect wires, and refuse incompatible ones", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    const run = await editor.dragBlock("On Run", 40, 40);
    const number = await editor.dragBlock("Number", 40, 220);
    const log = await editor.dragBlock("Log", 420, 80);

    await editor.connect(editor.output(run, "Out"), editor.input(log, "In"));
    await expect(editor.wires).toHaveCount(1);

    // An incompatible pin dims while dragging and refuses the wire with a reason.
    const value = editor.output(number, "Value");
    const execIn = editor.input(log, "In");
    const message = editor.input(log, "Message");
    await editor.pullWire(value, execIn);
    await expect(execIn).toHaveAttribute("data-target", "dimmed");
    await expect(message).toHaveAttribute("data-target", "match");
    await editor.shot("01-incompatible-wire");
    await page.mouse.up();
    await expect(page.getByRole("alert")).toHaveText(
      "Log › In takes an execution wire, but Number › Value gives a number.",
    );
    await expect(editor.wires).toHaveCount(1);
    await editor.shot("02-refused-with-reason");

    // number → string is a safe conversion, marked on the wire.
    await editor.connect(value, message);
    await expect(editor.wires).toHaveCount(2);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.locator('[data-wire-type="number"] circle')).toHaveCount(1);
    await editor.shot("03-connected");

    await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(editor.console).toContainText("■ Finished");
    expect(editor.problems).toEqual([]);
  });

  test("a wire back to an earlier block is refused", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    const a = await editor.dragBlock("Log", 40, 60);
    const b = await editor.dragBlock("Delay", 420, 60);
    await editor.connect(editor.output(a, "Out"), editor.input(b, "In"));
    await editor.connect(editor.output(b, "Out"), editor.input(a, "In"));
    await expect(page.getByRole("alert")).toContainText("loop back");
    await expect(editor.wires).toHaveCount(1);
  });

  test("undo and redo everything, with one step per drag", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    const run = await editor.dragBlock("On Run", 40, 40);
    const log = await editor.dragBlock("Log", 420, 80);
    await editor.connect(editor.output(run, "Out"), editor.input(log, "In"));

    const before = await editor.center(log);
    await editor.dragBy(editor.header(log, "Log"), 60, 120);
    const after = await editor.center(log);
    expect(after.y - before.y).toBeGreaterThan(80);

    await page.keyboard.press("Control+z");
    expect(await editor.center(log)).toEqual(before);
    await page.keyboard.press("Control+Shift+z");
    expect(await editor.center(log)).toEqual(after);

    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(editor.wires).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(editor.nodes).toHaveCount(0);
    await editor.shot("04-undone");
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press("Control+y");
    }
    await expect(editor.nodes).toHaveCount(2);
    await expect(editor.wires).toHaveCount(1);

    await page.keyboard.press("Control+a");
    await page.keyboard.press("Delete");
    await expect(editor.nodes).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(editor.nodes).toHaveCount(2);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(editor.nodes).toHaveCount(0);
  });

  test("copy, paste, duplicate and cut, also between scripts", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const editor = new EditorPage(page);
    await editor.open();
    const run = await editor.dragBlock("On Run", 40, 40);
    const log = await editor.dragBlock("Log", 420, 80);
    await editor.connect(editor.output(run, "Out"), editor.input(log, "In"));

    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await page.mouse.move(400, 400);
    await page.keyboard.press("Control+v");
    await expect(editor.nodes).toHaveCount(4);
    await expect(editor.wires).toHaveCount(2);
    await page.keyboard.press("Control+d");
    await expect(editor.nodes).toHaveCount(6);
    await expect(editor.wires).toHaveCount(3);
    await editor.shot("05-pasted");
    await page.keyboard.press("Control+x");
    await expect(editor.nodes).toHaveCount(4);

    await editor.menu("New script");
    await expect(editor.nodes).toHaveCount(0);
    await page.mouse.move(400, 300);
    await page.keyboard.press("Control+v");
    await expect(editor.nodes).toHaveCount(2);
    await expect(editor.wires).toHaveCount(1);
  });

  test("the quick-add menu opens with Space, double-click and a dropped wire", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    const dialog = page.getByRole("dialog", { name: "Add block" });
    const options = dialog.getByRole("option");

    await page.mouse.move(400, 200);
    await page.keyboard.press("Space");
    await expect(dialog).toBeVisible();
    await page.keyboard.type("on rnu"); // fuzzy: finds On Run despite the typo
    await expect(options.first()).toContainText("On Run");
    await page.keyboard.press("Enter");
    await expect(editor.block("trigger.onRun")).toHaveCount(1);

    await editor.canvas.dblclick({ position: { x: 60, y: 300 } });
    await page.keyboard.type("get bal");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(editor.block("wallet.getBalance")).toHaveCount(1);

    // Dropping a wire offers compatible blocks only, and connects the chosen one.
    const balance = editor.output(editor.block("wallet.getBalance"), "Balance");
    await editor.pullWire(balance, { x: 760, y: 420 });
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Compare")).toHaveCount(0); // compares numbers by default
    await expect(dialog.getByText("Branch")).toHaveCount(0);
    await expect(options.filter({ hasText: "Transfer" })).toHaveCount(1);
    await editor.shot("06-quick-add-from-wire");
    await options.filter({ hasText: "Transfer" }).first().click();
    await expect(editor.block("action.transfer")).toHaveCount(1);
    await expect(editor.wires).toHaveCount(1);
    await page.keyboard.press("Control+z");
    await expect(editor.block("action.transfer")).toHaveCount(0);
    await expect(editor.wires).toHaveCount(0);

    await page.mouse.move(700, 300);
    await page.keyboard.press("Space");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(editor.problems).toEqual([]);
  });

  test("errors are marked on blocks, explained, and block Run", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    const run = await editor.dragBlock("On Run", 40, 60);
    const transfer = await editor.dragBlock("Transfer", 420, 60);
    await editor.connect(editor.output(run, "Out"), editor.input(transfer, "In"));
    const badge = transfer.locator('[data-issue="error"]');
    await badge.hover();
    await expect(page.getByRole("tooltip")).toContainText(
      "Transfer › From is required: connect a wallet or set a value.",
    );
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }),
    ).toBeDisabled();
    await editor.shot("07-error-tooltip");

    await transfer.getByRole("combobox", { name: "From" }).selectOption("Main");
    await transfer.getByRole("combobox", { name: "To", exact: true }).selectOption("Savings");
    await transfer.getByRole("textbox", { name: "Amount" }).fill("0.25");
    await transfer.getByRole("textbox", { name: "Amount" }).press("Enter");
    await expect(badge).toHaveCount(0);
    await page.getByRole("banner").getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(editor.console).toContainText("■ Finished");
    await page.getByRole("tab", { name: "Wallets" }).click();
    await expect(page.getByRole("complementary")).toContainText("1.25 ETH");
  });

  test("comments, reroute points, box selection and shortcuts", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    const run = await editor.dragBlock("On Run", 60, 100);
    const log = await editor.dragBlock("Log", 460, 100);
    await editor.connect(editor.output(run, "Out"), editor.input(log, "In"));

    // Box-select both blocks, then frame them with a comment.
    const pane = await editor.canvas.boundingBox();
    if (pane === null) {
      throw new Error("The canvas is not visible.");
    }
    await page.mouse.move(pane.x + 20, pane.y + 40);
    await page.mouse.down();
    await page.mouse.move(pane.x + 400, pane.y + 200, { steps: 5 });
    await page.mouse.move(pane.x + 720, pane.y + 330, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
    await page.keyboard.press("c");
    const comment = editor.block("comment");
    await expect(comment).toHaveCount(1);
    await comment.getByRole("textbox", { name: "Comment text" }).fill("Greeting");
    await page.keyboard.press("Enter");

    // Dragging the frame carries its blocks.
    const before = await editor.center(log);
    await editor.dragBy(comment.getByLabel("Drag comment"), 40, 60);
    expect((await editor.center(log)).y).toBeGreaterThan(before.y + 30);

    // Double-clicking a wire adds a reroute point.
    const start = await editor.center(editor.output(run, "Out"));
    const end = await editor.center(editor.input(log, "In"));
    await page.mouse.dblclick((start.x + end.x) / 2, (start.y + end.y) / 2);
    await expect(editor.block("core.reroute")).toHaveCount(1);
    await expect(editor.wires).toHaveCount(2);
    await editor.shot("08-comment-and-reroute");

    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard and mouse" })).toBeVisible();
    await editor.shot("09-cheatsheet");
  });

  test("scripts survive a reload, and export and import round-trip", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    await editor.dragBlock("On Run", 60, 100);
    await page.getByRole("textbox", { name: "Script name" }).fill("My first script");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status", { name: "Save status" })).toHaveText(/^Saved/);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Script name" })).toHaveValue("My first script");
    await expect(editor.nodes).toHaveCount(1);

    const downloading = page.waitForEvent("download");
    await editor.menu("Export JSON");
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("my-first-script.hilo.json");
    await editor.menu("New script");
    await expect(editor.nodes).toHaveCount(0);
    const file = page.getByLabel("Import script file");
    await file.setInputFiles(await download.path());
    await expect(editor.nodes).toHaveCount(1);
    await file.setInputFiles({
      name: "bad.json",
      mimeType: "application/json",
      buffer: Buffer.from('{"schemaVersion": 99}'),
    });
    await expect(page.getByRole("alert")).toContainText("Update Hilo to open it");
  });

  test("palette and console work with the keyboard alone", async ({ page }) => {
    const editor = new EditorPage(page);
    await editor.open();
    await page.getByRole("searchbox", { name: "Search blocks" }).fill("buy");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(editor.block("action.buyToken")).toHaveCount(1);
    const resizer = page.getByRole("separator", { name: "Resize console" });
    await resizer.focus();
    await page.keyboard.press("ArrowUp");
    await expect(resizer).toHaveAttribute("aria-valuenow", "170");
  });
});
