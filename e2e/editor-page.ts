import { expect, type Locator, type Page } from "@playwright/test";
import { freshLink } from "./runner-data";

/** What a person sees and does in the editor. Uses the real mouse and keyboard only. */
export class EditorPage {
  readonly canvas: Locator;
  readonly nodes: Locator;
  readonly wires: Locator;
  readonly console: Locator;
  readonly stop: Locator;
  readonly problems: string[] = [];

  constructor(readonly page: Page) {
    this.canvas = page.locator(".react-flow__pane");
    this.nodes = page.locator(".react-flow__node");
    this.wires = page.locator("[data-wire]");
    this.console = page.getByRole("log", { name: "Console output" });
    this.stop = page.getByRole("banner").getByRole("button", { name: "Stop" });
    page.on("pageerror", (error) => this.problems.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") {
        this.problems.push(message.text());
      }
    });
  }

  /** Opens the editor with a one-time link of its own, as a person would. */
  async open(link?: string): Promise<void> {
    await this.page.goto(link ?? (await freshLink()));
    await expect(this.console).toContainText("Runner online");
  }

  async shot(name: string): Promise<void> {
    await this.page.screenshot({ path: `artifacts/m3/${name}.png` });
  }

  /** Drags a block from the palette to a point of the canvas. */
  async dragBlock(title: string, x: number, y: number): Promise<Locator> {
    await this.page
      .getByRole("navigation", { name: "Block palette" })
      .getByRole("button", { name: title, exact: true })
      .dragTo(this.canvas, { targetPosition: { x, y } });
    // A new block is selected, and its ID keeps pointing at it whatever is added later.
    const added = this.page.locator(".react-flow__node.selected");
    await expect(added.getByText(title, { exact: true }).first()).toBeVisible();
    const id = await added.getAttribute("data-id");
    return this.page.locator(`.react-flow__node[data-id="${id ?? ""}"]`);
  }

  block(type: string): Locator {
    return this.page.locator(`[data-node-type="${type}"]`);
  }

  input(block: Locator, label: string): Locator {
    return block.locator(`.hilo-pin[aria-label^="${label} ("][aria-label$=" input)"]`);
  }

  output(block: Locator, label: string): Locator {
    return block.locator(`.hilo-pin[aria-label^="${label} ("][aria-label$=" output)"]`);
  }

  async center(target: Locator): Promise<{ x: number; y: number }> {
    const box = await target.boundingBox();
    if (box === null) {
      throw new Error("The element is not visible.");
    }
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  /** Presses on a pin and drags the wire to another element, without letting go. */
  async pullWire(from: Locator, to: Locator | { x: number; y: number }): Promise<void> {
    const start = await this.center(from);
    const end = "x" in to ? to : await this.center(to);
    await this.page.mouse.move(start.x, start.y);
    await this.page.mouse.down();
    await this.page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 5 });
    await this.page.mouse.move(end.x, end.y, { steps: 5 });
  }

  async connect(from: Locator, to: Locator): Promise<void> {
    await this.pullWire(from, to);
    await this.page.mouse.up();
  }

  async dragBy(target: Locator, dx: number, dy: number): Promise<void> {
    const start = await this.center(target);
    await this.page.mouse.move(start.x, start.y);
    await this.page.mouse.down();
    await this.page.mouse.move(start.x + dx / 2, start.y + dy / 2, { steps: 5 });
    await this.page.mouse.move(start.x + dx, start.y + dy, { steps: 5 });
    await this.page.mouse.up();
  }

  header(block: Locator, title: string): Locator {
    return block.getByText(title, { exact: true }).first();
  }

  async menu(item: string | RegExp): Promise<void> {
    await this.page.getByRole("button", { name: "Script menu" }).click();
    await this.page.getByRole("menuitem", { name: item }).click();
  }

  async openWeeklyDca(): Promise<void> {
    await this.menu("Example: Weekly investment");
    await expect(this.nodes).toHaveCount(12);
    await this.page.keyboard.press("f");
    await this.page.waitForTimeout(300); // framing is animated
  }
}
