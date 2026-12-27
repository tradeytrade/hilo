import type { RunEvent } from "@hilo/engine";
import { GraphSchema, type Graph } from "@hilo/graph";
import { afterEach, describe, expect, it } from "vitest";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";

/** On Run → Delay 60 s → Log: still running when the switch is pressed. */
const slowScript: Graph = GraphSchema.parse({
  schemaVersion: 1,
  id: "scr_slow",
  name: "Slow",
  settings: { chainDefault: "anvil-base-fork" },
  nodes: [
    { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
    { id: "d", type: "flow.delay", position: { x: 0, y: 0 }, literals: { seconds: 60 } },
    { id: "l", type: "output.log", position: { x: 0, y: 0 }, literals: { message: "too late" } },
  ],
  edges: [
    { id: "e1", from: { node: "s", pin: "exec" }, to: { node: "d", pin: "exec" } },
    { id: "e2", from: { node: "d", pin: "exec" }, to: { node: "l", pin: "exec" } },
  ],
});

describe("the kill switch (R10)", () => {
  const runners: TestRunner[] = [];
  afterEach(async () => {
    for (const runner of runners.splice(0)) {
      await runner.close();
    }
  });

  it("stops running scripts, refuses new runs, survives a restart and resets only with the password", async () => {
    const runner = await startTestRunner();
    runners.push(runner);
    await runner.setUpVault();
    const events: RunEvent[] = [];
    const states: unknown[] = [];
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as { type: string; event?: RunEvent; state?: unknown };
        if (message.type === "run" && message.event !== undefined) {
          events.push(message.event);
        }
        if (message.type === "kill-switch") {
          states.push(message.state);
        }
      },
    });
    expect((await runner.call("GET", "/api/v1/kill-switch")).json()).toMatchObject({ on: false });

    const start = { graph: slowScript, triggerId: "s", mode: "fork" };
    await runner.call("POST", "/api/v1/runs", start);
    await expect
      .poll(() => events.some((event) => event.type === "node:start" && event.nodeId === "d"))
      .toBe(true);

    const pressed = await runner.call("POST", "/api/v1/kill-switch", { reason: "panic" });
    expect(pressed.json()).toMatchObject({ on: true, reason: "Pressed in the editor: panic" });
    expect(states).toEqual([expect.objectContaining({ on: true })]);
    await expect.poll(() => events.at(-1)).toMatchObject({ type: "run:finished" });
    expect(events.at(-1)).not.toMatchObject({ status: "succeeded" });
    expect(events.some((event) => event.type === "log" && event.message === "too late")).toBe(
      false,
    );

    const refused = await runner.call("POST", "/api/v1/runs", start);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: string }>().error).toMatch(/kill switch is on.*Reset it/);
    expect((await runner.call("GET", "/api/v1/session")).json()).toMatchObject({
      killSwitch: { on: true },
    });

    // A restart does not quietly undo it.
    await runner.close({ keep: true });
    runners.length = 0;
    const again = await startTestRunner({}, {}, runner.dir);
    runners.push(again);
    expect((await again.call("GET", "/api/v1/kill-switch")).json()).toMatchObject({
      on: true,
      reason: "Pressed in the editor: panic",
    });
    expect(again.ctx.runs.killSwitch.tripped).toBe(true);
    expect((await again.call("POST", "/api/v1/runs", start)).statusCode).toBe(409);

    const wrong = await again.call("POST", "/api/v1/kill-switch/reset", { password: "nope" });
    expect(wrong.statusCode).toBeGreaterThanOrEqual(400);
    expect(again.ctx.runs.killSwitch.tripped).toBe(true);

    const reset = await again.call("POST", "/api/v1/kill-switch/reset", {
      password: TEST_PASSWORD,
    });
    expect(reset.json()).toMatchObject({ on: false });
    expect(again.ctx.runs.killSwitch.tripped).toBe(false);
    expect((await again.call("POST", "/api/v1/runs", start)).statusCode).toBe(200);
  });

  it("pressing needs no password and a second press changes nothing", async () => {
    const runner = await startTestRunner();
    runners.push(runner);
    const first = (await runner.call("POST", "/api/v1/kill-switch")).json<{ at: number }>();
    const second = (
      await runner.call("POST", "/api/v1/kill-switch", { reason: "x" })
    ).json<unknown>();
    expect(second).toMatchObject({ on: true, at: first.at });
  });
});
