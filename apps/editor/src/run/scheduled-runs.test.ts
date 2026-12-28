import type { RunEvent } from "@hilo/engine";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as RunnerStore from "../runner/runner-store";
import { useSchedules, type ScheduleView } from "../runner/schedules-store";
import { useRunStore } from "./run-store";
import { watchScheduledRuns } from "./scheduled-runs";

const listeners = vi.hoisted(() => new Set<(message: { event: RunEvent }) => void>());

vi.mock("../runner/runner-store", async (importOriginal) => ({
  ...(await importOriginal<typeof RunnerStore>()),
  onRunnerRun: (listener: (message: { event: RunEvent }) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  refreshBalances: () => Promise.resolve(),
}));

function emit(event: RunEvent): void {
  for (const listener of listeners) {
    listener({ event });
  }
}

const schedule = {
  id: "sch_1",
  kind: "cron",
  scriptId: "scr_dca",
  scriptName: "Weekly DCA",
  triggerId: "every",
  cron: "* * * * *",
  timezone: "UTC",
  mode: "fork",
  network: "solana",
  request: { walletId: "w", budgets: [], recipients: [], ownWallets: true, swaps: false, hours: 1 },
  state: "active",
  createdAt: 0,
  missed: { count: 0, recent: [] },
  next: [],
  grant: undefined,
  resumable: false,
} satisfies ScheduleView;

describe("scheduled runs in the console", () => {
  beforeEach(() => {
    listeners.clear();
    useRunStore.setState({ lines: [] });
    useSchedules.setState({ schedules: [schedule] });
  });

  it("names the script, tags where it runs, and ignores runs no schedule started", () => {
    const stop = watchScheduledRuns();
    const at = Date.parse("2026-12-07T09:00:00Z");
    const started = (runId: string, scriptId: string, triggerId: string): RunEvent => ({
      type: "run:started",
      runId,
      seq: 0,
      at,
      scriptId,
      triggerId,
      mode: "fork",
      resumed: false,
    });
    const said = (runId: string, message: string): RunEvent => ({
      type: "log",
      runId,
      seq: 1,
      at,
      nodeId: "l",
      stepKey: "l",
      level: "info",
      message,
    });
    emit(started("run_other", "scr_open", "start"));
    emit(started("run_1", "scr_dca", "every"));
    emit(said("run_1", "bought"));
    emit(said("run_other", "not mine"));
    stop();

    const lines = useRunStore.getState().lines;
    expect(lines.map((line) => line.text)).toEqual([
      expect.stringMatching(/^⏱ Weekly DCA \(scheduled\): ▶ .*fork.*, started by its schedule$/i),
      expect.stringMatching(/^⏱ Weekly DCA: .*bought/),
    ]);
    expect(lines.every((line) => line.place === "fork" && line.network === "solana")).toBe(true);
  });
});
