import type { ExecutionMode, RunEvent, RunEventBody } from "@hilo/engine";
import { describe, expect, it } from "vitest";
import { describeCron } from "../canvas/values/describe-cron";
import { describeEvent } from "./describe-event";

const tx = { chainId: 1, hash: `0x${"ab".repeat(32)}` } as const;
const step = { nodeId: "n", stepKey: "n@a#0/b#2" };
const text = (body: RunEventBody, mode: ExecutionMode = "fork"): string | undefined => {
  const event: RunEvent = { ...body, runId: "r", seq: 0, at: 0 };
  return describeEvent(event, () => "Block", mode)?.text;
};

describe("describeEvent", () => {
  it.each<[RunEventBody, string | undefined]>([
    [{ type: "run:invalid", issues: [] }, "The script has errors and was not run."],
    [
      { type: "run:started", scriptId: "s", triggerId: "t", mode: "simulation", resumed: false },
      "▶ Simulation in this browser (play money; nothing is sent to any chain), started by Block",
    ],
    [
      { type: "run:started", scriptId: "s", triggerId: "t", mode: "fork", resumed: false },
      "▶ Fork run in the runner, on the local Base fork, started by Block",
    ],
    [
      { type: "run:started", scriptId: "s", triggerId: "t", mode: "testnet", resumed: false },
      "▶ Testnet run in the runner, on Base Sepolia, started by Block",
    ],
    [{ type: "node:start", inputs: {}, ...step }, "Block"],
    [
      { type: "node:error", error: { code: "timeout", message: "Too slow." }, ...step },
      "Block ✗ Too slow.",
    ],
    [
      { type: "node:retry", attempt: 1, delayMs: 5, ...step },
      "Block: attempt 1 failed, trying again",
    ],
    [{ type: "confirm:resolved", approved: false, ...step }, "Rejected"],
    [{ type: "confirm:resolved", approved: true, ...step }, "Confirmed automatically (simulation)"],
    [{ type: "tx:submitted", tx, summary: "Pay", ...step }, "Pay"],
    [{ type: "tx:confirmed", tx, ...step }, "✓ confirmed 0xabab…abab"],
    [{ type: "tx:failed", tx, reason: "Reverted.", ...step }, "✗ Reverted."],
    [{ type: "run:finished", status: "succeeded" }, "■ Finished"],
    [
      { type: "run:finished", status: "failed", error: { code: "rpc", message: "No." } },
      "■ Failed: No.",
    ],
    [{ type: "run:finished", status: "killed" }, "■ Stopped"],
    [{ type: "node:evaluated", outputs: {}, ...step }, undefined],
  ])("%j", (body, expected) => {
    expect(text(body)).toBe(expected);
  });

  it("says which loop item a line belongs to", () => {
    const item = (body: RunEventBody): string | undefined =>
      describeEvent({ ...body, runId: "r", seq: 0, at: 0 }, () => "Block", "fork")?.item;
    expect(item({ type: "node:start", inputs: {}, ...step })).toBe("1.3");
    expect(item({ type: "node:start", inputs: {}, nodeId: "n", stepKey: "n" })).toBeUndefined();
    const failed = {
      type: "loop:item",
      nodeId: "l",
      stepKey: "l",
      index: 1,
      total: 4,
      succeeded: 1,
      failed: 1,
      error: { code: "rpc", message: "No." },
    } as const;
    expect(item(failed)).toBe("2");
    expect(text(failed)).toBe("Block: this item failed (1 of 4 so far); going on without it");
  });

  it("never lets a simulated transaction read like a real one", () => {
    expect(text({ type: "tx:submitted", tx, summary: "Pay", ...step }, "simulation")).toBe(
      "Pay (simulated)",
    );
    expect(text({ type: "tx:confirmed", tx, ...step }, "simulation")).toBe(
      "✓ simulated: no transaction was sent (play hash 0xabab…abab)",
    );
  });
});

describe("describeCron", () => {
  it.each([
    ["0 9 * * 1", "Mon 09:00"],
    ["30 18 * * *", "Daily 18:30"],
    ["0 9 * * 1-5", "Mon–Fri 09:00"],
    ["5 * * * *", "Hourly at :05"],
    ["*/15 * * * *", "Every 15 min"],
    ["* * * * *", "Every minute"],
    ["0 9 1 * *", "Monthly, day 1, 09:00"],
    ["0 9 * * 1,3", "Mon, Wed 09:00"],
    ["0 10 * * 6,0", "Sat, Sun 10:00"],
    ["0 */2 * * *", "0 */2 * * *"],
    ["1-5 * * * *", "1-5 * * * *"],
  ])("%s reads as %s", (cron, expected) => {
    expect(describeCron(cron)).toBe(expected);
  });
});
