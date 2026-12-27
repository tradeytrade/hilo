import { expect, type CDPSession, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page";
import { bigScript } from "./big-script";
import { test } from "./test";

const BLOCKS = 200;
const WIRES = 300;
/** Frames slower than this feel like a stutter. Generous, because CI renders in software. */
const MAX_P95_MS = process.env.CI === undefined ? 34 : 100;

interface Frames {
  frames: number;
  fps: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  over50Ms: number;
  /** Main-thread work per frame. 16.7 ms is the whole budget at 60 fps. */
  workMs: number;
}

/** Times every animation frame while `action` runs. */
async function measure(page: Page, cdp: CDPSession, action: () => Promise<void>): Promise<Frames> {
  const taskSeconds = async (): Promise<number> => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return metrics.find((metric) => metric.name === "TaskDuration")?.value ?? 0;
  };
  await page.evaluate(() => {
    const times: number[] = [];
    const state = { times, on: true };
    Object.assign(window, { frameTimes: state });
    const tick = (now: number): void => {
      times.push(now);
      if (state.on) {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  const before = await taskSeconds();
  await action();
  const busyMs = ((await taskSeconds()) - before) * 1000;
  const times = await page.evaluate(() => {
    const { frameTimes } = window as unknown as { frameTimes: { times: number[]; on: boolean } };
    frameTimes.on = false;
    return frameTimes.times;
  });
  const deltas = times.slice(1).map((time, i) => time - (times[i] ?? time));
  const sorted = [...deltas].sort((a, b) => a - b);
  const pick = (share: number): number =>
    Math.round((sorted[Math.floor((sorted.length - 1) * share)] ?? 0) * 10) / 10;
  const total = deltas.reduce((sum, delta) => sum + delta, 0);
  return {
    frames: deltas.length,
    fps: Math.round((deltas.length / total) * 1000),
    medianMs: pick(0.5),
    p95Ms: pick(0.95),
    maxMs: pick(1),
    over50Ms: deltas.filter((delta) => delta > 50).length,
    workMs: Math.round((busyMs / deltas.length) * 10) / 10,
  };
}

test(`${String(BLOCKS)} blocks and ${String(WIRES)} wires stay smooth`, async ({ page }, info) => {
  test.setTimeout(240_000);
  const script = bigScript();
  expect(script.nodes).toHaveLength(BLOCKS);
  expect(script.edges).toHaveLength(WIRES);

  const editor = new EditorPage(page);
  await editor.open();
  await page.getByLabel("Import script file").setInputFiles({
    name: "big.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ schemaVersion: 1, id: "big", name: "Big", settings: {}, ...script }),
    ),
  });
  await expect(editor.nodes).toHaveCount(BLOCKS);
  await expect(editor.wires).toHaveCount(WIRES);
  await page.waitForTimeout(1_500); // autosave and first layout
  await editor.shot("15-200-blocks");

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const box = await editor.canvas.boundingBox();
  if (box === null) {
    throw new Error("The canvas is not visible.");
  }
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const viewport = page.locator(".react-flow__viewport");
  const block = page.locator('.react-flow__node[data-id="d50"]');
  const header = editor.header(block, "Delay");
  const transform = (): Promise<string> => viewport.evaluate((node) => node.style.transform);
  const position = (): Promise<string> => block.evaluate((node) => node.style.transform);

  /** Two loops of the mouse, ending away from the start. */
  const circle = async (from: { x: number; y: number }, radius: number): Promise<void> => {
    const steps = 120;
    for (let i = 0; i <= steps; i += 1) {
      const angle = (i / steps) * 4.5 * Math.PI;
      await page.mouse.move(
        from.x + Math.sin(angle) * radius,
        from.y + (1 - Math.cos(angle)) * radius * 0.5,
      );
      await page.waitForTimeout(8);
    }
  };
  const results: Record<string, Frames> = {};
  /** Runs an action, and proves that it changed what it should have. */
  const run = async (
    name: string,
    changed: () => Promise<string>,
    action: () => Promise<void>,
  ): Promise<void> => {
    const before = await changed();
    results[name] = await measure(page, cdp, action);
    expect(await changed(), `${name} had no effect`).not.toBe(before);
  };
  const drag = async (name: string): Promise<void> => {
    const start = await editor.center(header);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const before = await position();
    await run(name, position, () => circle(start, 100));
    await page.mouse.up();
    await page.keyboard.press("Control+z");
    await expect.poll(position).toBe(before);
  };

  const frameAll = async (): Promise<void> => {
    await page.keyboard.press("f");
    let last = "";
    await expect(async () => {
      const now = await transform();
      const settled = now === last;
      last = now;
      expect(settled).toBe(true);
    }).toPass({ intervals: [400] });
  };

  const suite = async (label: string): Promise<void> => {
    await frameAll();
    results[`idle${label}`] = await measure(page, cdp, () => page.waitForTimeout(1_000));
    await page.mouse.move(center.x, center.y);
    await page.mouse.down({ button: "middle" });
    await run(`pan${label}`, transform, () => circle(center, 120));
    await page.mouse.up({ button: "middle" });
    await page.mouse.move(center.x, center.y);
    await run(`zoom${label}`, transform, async () => {
      for (let i = 0; i < 81; i += 1) {
        await page.mouse.wheel(0, i < 40 ? -40 : 40);
        await page.waitForTimeout(16);
      }
    });
    await frameAll();
    await drag(`drag 1 block${label}`);
    await page.keyboard.press("Control+a");
    await drag(`drag all 200${label}`);
    await editor.canvas.click({ position: { x: 5, y: 5 } });
  };

  await suite("");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await suite(", CPU 4x slower");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

  await info.attach("frames.json", {
    body: JSON.stringify(results, null, 2),
    contentType: "application/json",
  });
  // eslint-disable-next-line no-console -- the measurements are the point of this test
  console.table(results);
  for (const name of ["pan", "zoom", "drag 1 block", "drag all 200"]) {
    expect(results[name]?.p95Ms, name).toBeLessThanOrEqual(MAX_P95_MS);
  }
  expect(editor.problems).toEqual([]);
});
