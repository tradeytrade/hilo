import { weeklyDca } from "@hilo/nodes";
import { beforeEach, describe, expect, it } from "vitest";
import { emptyGraph, useDocStore } from "../document/doc-store";
import { createNode } from "../document/node-types";
import type { FromSimulator } from "./protocol";
import {
  clearConsole,
  setSimulator,
  startSimulation,
  stopSimulation,
  useRunStore,
} from "./run-store";
import { simulate } from "./simulate";

const state = () => useRunStore.getState();

/** Runs in-process instead of in a Web Worker. */
function inProcess(stepDelayMs = 0): Promise<void>[] {
  let controller = new AbortController();
  const runs: Promise<void>[] = [];
  setSimulator({
    start: (request, receive: (message: FromSimulator) => void) => {
      controller = new AbortController();
      runs.push(simulate({ ...request, stepDelayMs }, controller.signal, receive));
    },
    stop: () => {
      controller.abort();
    },
  });
  return runs;
}

describe("simulation runs", () => {
  beforeEach(() => {
    clearConsole();
    useRunStore.setState({ history: [] });
    useDocStore.getState().load(weeklyDca);
  });

  it("runs the Weekly investment script and records everything the UI shows", async () => {
    const runs = inProcess();
    expect(startSimulation()).toBeUndefined();
    expect(state().running).toBe(true);
    expect(state().nodes.get("notify")?.status).toBe("pending");
    await Promise.all(runs);
    expect(state().running).toBe(false);
    expect(state().history).toMatchObject([
      { scriptName: "Weekly investment", status: "succeeded", steps: 16 },
    ]);
    expect(state().nodes.get("buy")).toMatchObject({ status: "success", count: 4 });
    expect(state().nodes.get("buy")?.outputs?.received?.type).toBe("amount");
    expect(state().activeEdges.size).toBe(0);
    const followed = weeklyDca.edges.filter((edge) => state().doneEdges.has(edge.id));
    expect(followed.map((edge) => `${edge.from.node}.${edge.from.pin}`)).toEqual([
      "schedule.exec",
      "repeat.each",
      "check.yes",
      "buy.exec",
      "repeat.completed",
      "transfer.exec",
    ]);
    expect(state().wallets.find((wallet) => wallet.label === "Savings")?.balances[0]).toBe(
      "1.01 ETH",
    );
    const text = state()
      .lines.map((line) => line.text)
      .join("\n");
    expect(text).toMatch(/▶ Simulation in this browser .+, started by Schedule/);
    expect(state().lines).toContainEqual(
      expect.objectContaining({ text: "Buy Token", item: "4", nodeId: "buy" }),
    );
    expect(state().nodes.get("repeat")?.progress).toEqual({ total: 4, succeeded: 4, failed: 0 });
    expect(text).toMatch(/✓ simulated: no transaction was sent/);
    expect(text).not.toMatch(/✓ confirmed/);
    expect(state().lines.every((line) => line.place === "simulation")).toBe(true);
    expect(text).toMatch(/Notification: Weekly investment done\.\n■ Finished/);
  });

  it("stops while running and can start again", async () => {
    const runs = inProcess(20);
    startSimulation();
    expect(startSimulation()).toMatch(/already in progress/);
    await new Promise((resolve) => setTimeout(resolve, 60));
    stopSimulation();
    await Promise.all(runs);
    expect(state().history[0]?.status).toBe("cancelled");
    expect([...state().nodes.values()].some((run) => run.status === "running")).toBe(false);
    expect(state().lines.at(-1)?.text).toMatch(/■ Stopped/);
    const again = inProcess();
    expect(startSimulation()).toBeUndefined();
    await Promise.all(again);
  });

  it("shows which block failed and why", async () => {
    const runs = inProcess();
    const nodes = weeklyDca.nodes.map((node) =>
      node.id === "main" ? { ...node, config: { walletId: "w9" } } : node,
    );
    useDocStore.getState().load({ ...weeklyDca, nodes });
    startSimulation();
    await Promise.all(runs);
    expect(state().history[0]?.status).toBe("failed");
    const failed = [...state().nodes].filter(([, run]) => run.status === "error");
    expect(failed.map(([id]) => id)).toHaveLength(1);
    expect(failed[0]?.[1].error).toMatch(/no wallet with the ID "w9"/);
    expect(state().lines.some((line) => line.tone === "error")).toBe(true);
  });

  it("refuses to start an invalid script or one without a trigger", () => {
    void inProcess();
    useDocStore.getState().load(emptyGraph());
    expect(startSimulation()).toMatch(/Fix the errors/);
    const run = createNode("trigger.onRun", { x: 0, y: 0 });
    const transfer = createNode("action.transfer", { x: 0, y: 0 });
    useDocStore.getState().add({ nodes: [run, transfer] });
    useDocStore
      .getState()
      .connect({ node: run.id, pin: "exec" }, { node: transfer.id, pin: "exec" });
    expect(startSimulation()).toMatch(/Fix the errors/);
    expect(state().running).toBe(false);
  });
});
