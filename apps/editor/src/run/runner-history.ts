import { runnerFetch } from "../runner/client";
import { onRunnerConnected, onRunnerRun } from "../runner/runner-store";
import { addRunnerRuns, useRunStore, type RunnerRun } from "./run-store";

/** Reads the runner's runs into the history: those from before a reload, and scheduled ones. */
export async function loadRunnerHistory(): Promise<void> {
  const { runs } = await runnerFetch<{ runs: RunnerRun[] }>("/api/v1/runs");
  addRunnerRuns(runs);
}

/**
 * Keeps the history in step with the runner: on connecting, and when a run this tab does not
 * follow (a schedule's, another tab's) ends.
 */
export function watchRunnerHistory(): () => void {
  const load = (): void => {
    void loadRunnerHistory().catch(() => undefined);
  };
  const offConnected = onRunnerConnected(load);
  const offRun = onRunnerRun(({ event }) => {
    const known = useRunStore.getState().history.some((run) => run.runId === event.runId);
    if (event.type === "run:finished" && !known) {
      load();
    }
  });
  return () => {
    offConnected();
    offRun();
  };
}
