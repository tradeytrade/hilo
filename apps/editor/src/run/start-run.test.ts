import type { RunEvent } from "@hilo/engine";
import { weeklyDca } from "@hilo/nodes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDocStore } from "../document/doc-store";
import type * as RunnerStore from "../runner/runner-store";
import { useUi } from "../ui-store";
import {
  addRunnerRuns,
  clearConsole,
  forgetRunnerRuns,
  useRunStore,
  type RunnerRun,
} from "./run-store";
import { resumeRun, startRun } from "./start-run";

const listeners = new Set<(message: { event: RunEvent }) => void>();
const posted: { url: string; body: unknown }[] = [];

vi.mock("../runner/client", () => ({
  runnerFetch: (url: string, init?: { body?: unknown }) => {
    posted.push({ url, body: init?.body });
    return Promise.resolve(url === "/api/v1/runs" ? { runId: "run-1" } : {});
  },
}));

vi.mock("../runner/runner-store", async (original) => ({
  ...(await original<typeof RunnerStore>()),
  isConnected: () => true,
  refreshBalances: () => Promise.resolve(),
  onRunnerRun: (listener: (message: { event: RunEvent }) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

function emit(event: RunEvent): void {
  for (const listener of listeners) {
    listener({ event });
  }
}

describe("startRun runs only in the selected mode", () => {
  beforeEach(() => {
    posted.length = 0;
    listeners.clear();
    clearConsole();
    useRunStore.setState({ history: [], running: false });
    useDocStore.getState().load(weeklyDca);
  });

  it("sends the selected mode to the runner, and tags the run with it", async () => {
    useUi.setState({ mode: "testnet" });
    expect(await startRun()).toBeUndefined();
    expect(posted).toEqual([
      { url: "/api/v1/runs", body: expect.objectContaining({ mode: "testnet" }) as unknown },
    ]);
    expect(useRunStore.getState().history[0]?.mode).toBe("testnet");
  });

  it("stops a run the runner reports in another mode, and never shows it as this one", async () => {
    useUi.setState({ mode: "testnet" });
    await startRun();
    emit({
      type: "run:started",
      runId: "run-1",
      seq: 0,
      at: 0,
      scriptId: weeklyDca.id,
      triggerId: "t",
      mode: "fork",
      resumed: false,
    });
    const { history, lines, running } = useRunStore.getState();
    expect(history[0]).toMatchObject({ mode: "testnet", status: "failed" });
    expect(running).toBe(false);
    expect(lines.map((line) => line.text).join("\n")).toMatch(
      /started this run in fork mode, not testnet, so Hilo stopped it/,
    );
    expect(posted.at(-1)?.url).toBe("/api/v1/runs/run-1/cancel");
    // Anything else it sends is ignored.
    emit({ type: "run:finished", runId: "run-1", seq: 1, at: 1, status: "succeeded" });
    expect(useRunStore.getState().history[0]?.status).toBe("failed");
  });
});

describe("runs the runner lists (after a reload, or a schedule's)", () => {
  const listed = (overrides: Partial<RunnerRun> = {}): RunnerRun => ({
    id: "r1",
    scriptId: weeklyDca.id,
    scriptName: weeklyDca.name,
    mode: "fork",
    chain: "anvil-base-fork",
    triggerId: "schedule",
    steps: 4,
    status: "interrupted",
    startedAt: Date.parse("2026-12-20T10:00:00Z"),
    ...overrides,
  });

  beforeEach(() => {
    posted.length = 0;
    useRunStore.setState({ history: [], running: false });
    useDocStore.getState().load(weeklyDca);
  });

  it("joins the history newest first, once, with where they ran", () => {
    addRunnerRuns([
      listed(),
      listed({ id: "r2", status: "succeeded", startedAt: Date.parse("2026-12-20T11:00:00Z") }),
      // From before the runner recorded the chain, or a simulation: left out.
      listed({ id: "old", chain: null }),
      listed({ id: "sim", mode: "simulation" }),
    ]);
    addRunnerRuns([listed()]);
    const { history } = useRunStore.getState();
    expect(history.map((run) => run.runId)).toEqual(["r2", "r1"]);
    expect(history[1]).toMatchObject({ network: "base", mode: "fork", steps: 4 });
  });

  it("forgets them after the vault reset, and keeps the simulations", () => {
    addRunnerRuns([listed()]);
    useRunStore.setState(({ history }) => ({
      history: [...history, { ...history[0]!, runId: "local", mode: "simulation" }],
    }));
    forgetRunnerRuns();
    expect(useRunStore.getState().history.map((run) => run.runId)).toEqual(["local"]);
  });

  it("resumes one from the open copy of its script, on the chain it ran on", async () => {
    addRunnerRuns([listed()]);
    expect(await resumeRun("r1")).toBeUndefined();
    expect(posted.at(-1)).toMatchObject({
      url: "/api/v1/runs/r1/resume",
      body: {
        triggerId: "schedule",
        mode: "fork",
        graph: { id: weeklyDca.id, settings: { chainDefault: "anvil-base-fork" } },
      },
    });
  });

  it("asks to open its script first when another one is open", async () => {
    addRunnerRuns([listed({ scriptId: "another" })]);
    expect(await resumeRun("r1")).toBe(
      `Open “${weeklyDca.name}” first: a run resumes from its script.`,
    );
    expect(posted).toEqual([]);
  });
});
