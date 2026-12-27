import { Button } from "@hilo/ui";
import { clsx } from "clsx";
import type { ReactElement } from "react";
import { runPlace } from "../run/run-place";
import { log, useRunStore, type RunSummary } from "../run/run-store";
import { resumeRun } from "../run/start-run";
import { EmptyState } from "./empty-state";
import { Transactions } from "./transactions";

const STATUS: Record<RunSummary["status"], { text: string; tone: string }> = {
  running: { text: "Running", tone: "text-info" },
  succeeded: { text: "Finished", tone: "text-ok" },
  failed: { text: "Failed", tone: "text-danger" },
  cancelled: { text: "Stopped", tone: "text-warn" },
  killed: { text: "Killed", tone: "text-danger" },
  interrupted: { text: "Interrupted", tone: "text-warn" },
};

const RESUMABLE: readonly RunSummary["status"][] = ["failed", "cancelled", "killed", "interrupted"];

export function HistoryTab(): ReactElement {
  const history = useRunStore((state) => state.history);
  const running = useRunStore((state) => state.running);
  if (history.length === 0) {
    return (
      <>
        <EmptyState title="No runs yet">
          Run the script to see its runs here. Simulations are kept until you reload; runs in the
          runner stay listed.
        </EmptyState>
        <Transactions />
      </>
    );
  }
  return (
    <>
      <ul aria-label="Runs" className="space-y-1.5">
        {history.map((run) => (
          <li key={run.runId} className="rounded-md bg-panel-2 px-2.5 py-1.5">
            <div className="flex justify-between gap-2">
              <span className="truncate font-medium">{run.scriptName}</span>
              <span className={clsx("shrink-0", STATUS[run.status].tone)}>
                {STATUS[run.status].text}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <span
                data-place={run.mode}
                title={runPlace(run.mode, run.network).long}
                className={clsx(
                  "rounded-full border border-current px-1.5 font-semibold",
                  runPlace(run.mode, run.network).text,
                  run.mode === "mainnet" && "border-mainnet! bg-mainnet text-on-fill!",
                )}
              >
                {runPlace(run.mode, run.network).short}
              </span>
              <span>
                {run.startedAt.toLocaleTimeString("en-GB")} · {run.steps} steps
              </span>
            </div>
            {(run.resume ?? run.restored) !== undefined && RESUMABLE.includes(run.status) ? (
              <Button
                className="mt-1.5"
                disabled={running}
                title="Continue where it stopped. Steps that finished are skipped, and a transaction already sent is never sent again."
                onClick={() => {
                  void resumeRun(run.runId).then((problem) => {
                    if (problem !== undefined) {
                      log({ tone: "error", text: problem });
                    }
                  });
                }}
              >
                Resume
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <Transactions />
    </>
  );
}
