import { expect } from "@playwright/test";
import { freshLink } from "./runner-data";
import { test } from "./test";

const SCREENSHOT = "artifacts/m3/00-empty.png";

test("the editor renders its main regions", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(message.text());
    }
  });

  await page.goto(await freshLink());

  const topBar = page.getByRole("banner");
  const palette = page.getByRole("navigation", { name: "Block palette" });
  const canvas = page.getByRole("main", { name: "Canvas" });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const consolePanel = page.getByRole("region", { name: "Console" });

  for (const region of [topBar, palette, canvas, inspector, consolePanel]) {
    await expect(region).toBeVisible();
  }
  await expect(page.getByRole("radio", { name: /Simulation/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Mainnet off/ })).not.toBeChecked();
  await expect(consolePanel).toContainText("Runner online");
  await page.evaluate("document.fonts.ready");

  await page.screenshot({ path: SCREENSHOT });

  // Layout: the palette sits left of the canvas, the inspector right, the console below.
  const viewport = page.viewportSize();
  const [top, left, center, right, bottom] = await Promise.all(
    [topBar, palette, canvas, inspector, consolePanel].map((region) => region.boundingBox()),
  );
  if (!viewport || !top || !left || !center || !right || !bottom) {
    throw new Error("A main region has no layout box.");
  }
  expect(top.width).toBe(viewport.width);
  expect(left.x + left.width).toBeLessThanOrEqual(center.x);
  expect(center.x + center.width).toBeLessThanOrEqual(right.x);
  expect(center.y + center.height).toBeLessThanOrEqual(bottom.y);
  expect(bottom.y + bottom.height).toBeLessThanOrEqual(viewport.height);
  expect(bottom.x + bottom.width).toBeLessThanOrEqual(right.x);
  expect(right.y + right.height).toBe(viewport.height);

  expect(problems).toEqual([]);
});

test("a used link opens nothing in another tab", async ({ page, browser }) => {
  const link = await freshLink();
  await page.goto(link);
  await expect(page.getByRole("region", { name: "Console" })).toContainText("Runner online");
  const other = await browser.newPage();
  await other.goto(link);
  await expect(other.getByRole("region", { name: "Console" })).toContainText(
    "This link was already used",
  );
  expect(other.url()).not.toContain("code");
  await other.close();
});
