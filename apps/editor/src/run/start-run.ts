import type { ExecutionMode, RunEvent } from "@hilo/engine";
import { moveToChain, requireNetwork, versionOf, type Graph } from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { useDocStore } from "../document/doc-store";
import { issuesOf } from "../document/issues";
import { scriptNetwork } from "../networks/script-network";
import { MAINNET_LOCKED_HINT, networkProblem, placeName } from "../shell/modes";
import { runnerFetch } from "../runner/client";
import { walletRefOf } from "../runner/use-wallets";
import { useUi } from "../ui-store";
import { isConnected, onRunnerRun, refreshBalances, useRunner } from "../runner/runner-store";
import {
  beginRun,
  prepareRun,
  type RunHandle,
  type RunnerMode,
  type RunSummary,
  startSimulation,
  stopSimulation,
  useRunStore,
} from "./run-store";

let current: { readonly mode: ExecutionMode; readonly runId?: string } | undefined;

/**
 * Starts the open script in the mode selected in the top bar, and nowhere else: in the browser for
 * simulation, in the runner for the fork and testnets. It reads the mode itself, so no caller can
 * start a run somewhere other than what the user sees. Resolves to why it could not start.
 */
export async function startRun(preferredTrigger?: string): Promise<string | undefined> {
  const { mode } = useUi.getState();
  if (mode === "simulation") {
    const wallets = useRunner.getState().wallets.map(walletRefOf);
    const problem = startSimulation(preferredTrigger, isConnected() ? wallets : []);
    current = problem === undefined ? { mode } : undefined;
    return problem;
  }
  if (!isConnected()) {
    return "Connect to the runner first: open the link it printed.";
  }
  const { chains, connection } = useRunner.getState();
  if (mode === "mainnet" && (connection.state !== "connected" || !connection.mainnetEnabled)) {
    return MAINNET_LOCKED_HINT;
  }
  const prepared = prepareRun(preferredTrigger);
  if (typeof prepared === "string") {
    return prepared;
  }
  // The script says which network; the mode says which version of it.
  const network = scriptNetwork(prepared.graph);
  const chain = versionOf(network, mode);
  const missing = networkProblem(mode, network, chains);
  if (chain === undefined || missing !== undefined) {
    return `${missing ?? `${requireNetwork(network).name} cannot run here`}. Choose another mode or network.`;
  }
  const graph = moveToChain(prepared.graph, nodeRegistry, chain);
  // What fits the fork may not fit the testnet: a token may have no address there.
  const misfit = issuesOf(graph).find(({ severity }) => severity === "error");
  if (misfit !== undefined) {
    return `This script cannot run on ${placeName(mode, network)}. ${misfit.message}`;
  }
  return follow(graph, prepared.triggerId, mode, async () => {
    const started = await runnerFetch<{ runId: string }>("/api/v1/runs", {
      method: "POST",
      body: { graph, triggerId: prepared.triggerId, mode },
    });
    return started.runId;
  });
}

/**
 * Continues an interrupted runner run with the script it started with. Finished steps are skipped;
 * a step that had signed a transaction waits for that transaction instead of signing again.
 */
export async function resumeRun(runId: string): Promise<string | undefined> {
  const run = useRunStore.getState().history.find((entry) => entry.runId === runId);
  if (run === undefined || run.mode === "simulation") {
    return "Only runs in the runner can be resumed.";
  }
  if (useRunStore.getState().running) {
    return "A run is already in progress.";
  }
  if (!isConnected()) {
    return "Connect to the runner first: open the link it printed.";
  }
  const resume = run.resume ?? restoredScript(run);
  if (typeof resume === "string") {
    return resume;
  }
  const { graph, triggerId } = resume;
  const { mode } = run;
  return follow(graph, triggerId, mode, async () => {
    await runnerFetch(`/api/v1/runs/${runId}/resume`, {
      method: "POST",
      body: { graph, triggerId, mode },
    });
    return runId;
  });
}

/**
 * The script of a run listed from the runner: the open copy, on the chain it ran on. The runner
 * refuses it if its meaning changed since (the run's fingerprint), so nothing else can resume.
 */
function restoredScript(run: RunSummary): { graph: Graph; triggerId: string } | string {
  const { doc } = useDocStore.getState();
  if (run.restored === undefined) {
    return "Only runs in the runner can be resumed.";
  }
  if (doc.id !== run.restored.scriptId) {
    return `Open “${run.scriptName}” first: a run resumes from its script.`;
  }
  return {
    graph: moveToChain(doc, nodeRegistry, run.restored.chain),
    triggerId: run.restored.triggerId,
  };
}

/** Starts (or resumes) a runner run with `post`, and shows its events as they arrive. */
async function follow(
  graph: Graph,
  triggerId: string,
  mode: RunnerMode,
  post: () => Promise<string>,
): Promise<string | undefined> {
  // Events can arrive before the runner answers with the run's ID: keep them until then.
  const early: RunEvent[] = [];
  // Filled in once the runner has answered.
  const run: { handle?: RunHandle; id?: string } = {};
  const deliver = (event: RunEvent): void => {
    if (event.type === "run:started" && event.mode !== mode) {
      // The runner says it runs somewhere else than asked: never show it as this run, stop it.
      run.handle?.event({
        runId: event.runId,
        seq: event.seq,
        at: event.at,
        type: "run:finished",
        status: "failed",
        error: {
          code: "bad-value",
          message: `The runner started this run in ${event.mode} mode, not ${mode}, so Hilo stopped it. Nothing was confirmed.`,
        },
      });
      run.handle?.finish("failed");
      stop();
      current = undefined;
      void runnerFetch(`/api/v1/runs/${event.runId}/cancel`, { method: "POST" }).catch(() => {
        // Already over.
      });
      return;
    }
    run.handle?.event(event);
    if (event.type === "run:finished") {
      run.handle?.finish(event.status);
      stop();
      current = undefined;
      void refreshBalances();
    }
  };
  const stop = onRunnerRun(({ event }) => {
    if (run.id === undefined) {
      early.push(event);
    } else if (event.runId === run.id) {
      deliver(event);
    }
  });
  try {
    run.id = await post();
  } catch (error) {
    stop();
    return error instanceof Error ? error.message : String(error);
  }
  current = { mode, runId: run.id };
  run.handle = beginRun(graph, run.id, mode, { graph, triggerId });
  early.filter((event) => event.runId === run.id).forEach(deliver);
  return undefined;
}

export function stopRun(): void {
  if (current?.mode === "simulation" || current === undefined) {
    stopSimulation();
    return;
  }
  if (current.runId !== undefined) {
    void runnerFetch(`/api/v1/runs/${current.runId}/cancel`, { method: "POST" }).catch(() => {
      // Already finished.
    });
  }
}
