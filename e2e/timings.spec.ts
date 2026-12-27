import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { bigScript } from "./big-script";
import { EditorPage } from "./editor-page";
import { freshLink } from "./runner-data";
import { test } from "./test";

/**
 * How long the things people wait for take, on the production build: each measured five times,
 * median reported. `HILO_PERF_LABEL` names the file in artifacts/perf (for before/after tables).
 *
 * Budgets are for this machine class (a developer laptop); CI renders in software and gets twice.
 */
const BUDGETS_MS = {
  "startup to usable": 1_500,
  "cold startup, CPU 4x slower": 2_500,
  "first wallet balances": 500,
  "panel switch": 150,
  "open a 200-block script": 1_500,
  "simulation start": 300,
  "runner run start": 600,
} as const;
type Metric = keyof typeof BUDGETS_MS;
const SCALE = process.env.CI === undefined ? 1 : 2;
const ROUNDS = 5;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0);
};

async function timed(action: () => Promise<void>): Promise<number> {
  const start = performance.now();
  await action();
  return performance.now() - start;
}

const inspectorOf = (page: Page) => page.getByRole("complementary", { name: "Inspector" });

test("what people wait for stays within its budget", async ({ page }) => {
  test.setTimeout(300_000);
  const samples = new Map<Metric, number[]>();
  const add = (metric: Metric, ms: number): void => {
    samples.set(metric, [...(samples.get(metric) ?? []), ms]);
  };
  const editor = new EditorPage(page);

  for (let round = 0; round < ROUNDS; round += 1) {
    const link = await freshLink();
    const inspector = inspectorOf(page);
    // A real load each round: the link differs only after "#", which alone would not reload.
    await page.goto("about:blank");
    await page.goto(link);
    // Usable: the palette and canvas are there and the runner is connected. Timed by the page's
    // own clock, from the start of navigation.
    await expect(page.getByRole("navigation", { name: "Block palette" })).toBeVisible();
    await expect(editor.console).toContainText("Runner online");
    add("startup to usable", await page.evaluate(() => performance.now()));

    // Cold: nothing cached, on a CPU four times slower, as on a modest laptop's first visit.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.goto("about:blank");
    await page.goto(await freshLink());
    await expect(page.getByRole("navigation", { name: "Block palette" })).toBeVisible();
    await expect(editor.console).toContainText("Runner online");
    add("cold startup, CPU 4x slower", await page.evaluate(() => performance.now()));
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
    await cdp.detach();
    // Balances are read when the Wallets panel opens (it is not the first tab once a vault exists).
    add(
      "first wallet balances",
      await timed(async () => {
        await inspector.getByRole("tab", { name: "Wallets" }).click();
        await expect(inspector.getByText(/\d ETH/).first()).toBeVisible();
      }),
    );

    for (const [tab, shown] of [
      ["Properties", inspector.getByRole("tabpanel")],
      ["History", inspector.getByRole("tabpanel")],
      ["Schedules", inspector.getByRole("tabpanel")],
      ["Wallets", inspector.getByText(/\d ETH/).first()],
    ] as const) {
      add(
        "panel switch",
        await timed(async () => {
          await inspector.getByRole("tab", { name: tab }).click();
          await expect(inspector.getByRole("tab", { name: tab })).toHaveAttribute(
            "aria-selected",
            "true",
          );
          await expect(shown).toBeVisible();
        }),
      );
    }

    const script = bigScript();
    add(
      "open a 200-block script",
      await timed(async () => {
        await page.getByLabel("Import script file").setInputFiles({
          name: "big.json",
          mimeType: "application/json",
          buffer: Buffer.from(
            JSON.stringify({
              schemaVersion: 1,
              id: `big${String(round)}`,
              name: "Big",
              settings: {},
              ...script,
            }),
          ),
        });
        await expect(editor.nodes).toHaveCount(script.nodes.length);
      }),
    );

    await editor.menu("New script");
    await editor.dragBlock("On Run", 60, 60);
    const log = await editor.dragBlock("Log", 360, 60);
    const start2 = editor.block("trigger.onRun");
    await editor.connect(editor.output(start2, "Out"), editor.input(log, "In"));
    await log.getByRole("textbox", { name: "Message" }).fill("Hello");
    await log.getByRole("textbox", { name: "Message" }).press("Enter");
    await page.getByRole("radio", { name: /Simulation/ }).click();
    add(
      "simulation start",
      await timed(async () => {
        await page
          .getByRole("banner")
          .getByRole("button", { name: "Simulate", exact: true })
          .click();
        await expect(editor.console).toContainText("▶ Simulation");
      }),
    );
    await expect(editor.console).toContainText("■ Finished");
    await page.getByRole("radio", { name: /Fork/ }).click();
    add(
      "runner run start",
      await timed(async () => {
        await page.getByRole("button", { name: "Run on Base fork", exact: true }).click();
        await expect(editor.console).toContainText("▶ Fork run in the runner");
      }),
    );
    await expect(editor.console.getByText("■ Finished").last()).toBeVisible();
  }

  const metrics = Object.keys(BUDGETS_MS) as Metric[];
  const results = Object.fromEntries(
    metrics.map((metric) => [metric, median(samples.get(metric) ?? [])]),
  );
  const worst = Object.fromEntries(
    metrics.map((metric) => [metric, Math.round(Math.max(...(samples.get(metric) ?? [0])))]),
  );
  const label = process.env.HILO_PERF_LABEL ?? "latest";
  mkdirSync("artifacts/perf", { recursive: true });
  writeFileSync(
    `artifacts/perf/timings-${label}.json`,
    `${JSON.stringify({ median: results, worst }, null, 2)}\n`,
  );
  process.stdout.write(
    `${metrics
      .map(
        (metric) =>
          `${metric}: ${String(results[metric])} ms, worst ${String(worst[metric])} (budget ${String(BUDGETS_MS[metric] * SCALE)})`,
      )
      .join("\n")}\n`,
  );
  for (const [metric, ms] of Object.entries(results)) {
    expect.soft(ms, metric).toBeLessThanOrEqual(BUDGETS_MS[metric as Metric] * SCALE);
  }
});
