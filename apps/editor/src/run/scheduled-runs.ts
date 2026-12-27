import type { ScheduleView } from "../runner/schedules-store";
import { onRunnerRun, refreshBalances } from "../runner/runner-store";
import { scheduleOf } from "../runner/schedules-store";
import { describeEvent } from "./describe-event";
import { log } from "./run-store";

/** Events worth a line for a run nobody is watching on the canvas. */
const SHOWN = new Set([
  "run:started",
  "log",
  "node:error",
  "tx:submitted",
  "tx:confirmed",
  "tx:failed",
  "run:finished",
]);

/**
 * Shows the runs that schedules start in the console, tagged with where they run and named after
 * their script. They stay off the canvas: the open script may be another one.
 */
export function watchScheduledRuns(): () => void {
  const runs = new Map<
    string,
    Pick<ScheduleView, "scriptName" | "mode" | "network" | "kind" | "triggerId">
  >();
  return onRunnerRun(({ event }) => {
    if (event.type === "run:started") {
      const schedule = scheduleOf(event.scriptId, event.triggerId);
      if (schedule === undefined) {
        return;
      }
      runs.set(event.runId, schedule);
    }
    const run = runs.get(event.runId);
    if (run === undefined || !SHOWN.has(event.type)) {
      return;
    }
    // The open script may be another one, so blocks are not named; the trigger is known.
    const trigger = run.kind === "cron" ? "its schedule" : "a balance change";
    const line = describeEvent(
      event,
      (nodeId) => (nodeId === run.triggerId ? trigger : "a block"),
      run.mode,
      run.network,
    );
    if (line !== undefined) {
      const text =
        event.type === "run:started"
          ? `⏱ ${run.scriptName} (scheduled): ${line.text}`
          : `⏱ ${run.scriptName}: ${line.text}`;
      log({ tone: line.tone, text }, run.mode, run.network);
    }
    if (event.type === "run:finished") {
      runs.delete(event.runId);
      void refreshBalances();
    }
  });
}
