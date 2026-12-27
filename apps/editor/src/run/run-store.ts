import type { RunEvent, RunStatus, StepValues } from "@hilo/engine";
import {
  isExecPin,
  networkOfChain,
  versionOf,
  type ChainKey,
  type NetworkKey,
  type Graph,
  type GraphEdge,
  type WalletRef,
} from "@hilo/graph";
import { create } from "zustand";
import { useDocStore } from "../document/doc-store";
import { newId } from "../document/ids";
import { validateNow } from "../document/issues";
import { isTriggerNode, pinsOf, titleOf } from "../document/node-types";
import type { ExecutionMode } from "@hilo/engine";
import { scriptNetwork } from "../networks/script-network";
import { describeEvent, type ConsoleText } from "./describe-event";
import type { WalletView } from "./protocol";
import { walletViews } from "./simulate";
import { createWorkerSimulator, type Simulator } from "./simulator";

export type NodeStatus = "pending" | "running" | "success" | "error";

export interface NodeRun {
  readonly status: NodeStatus;
  /** How many times the block ran. */
  readonly count: number;
  readonly inputs?: StepValues;
  readonly outputs?: StepValues;
  readonly error?: string;
  /** Loops: how many items ended so far. */
  readonly progress?: LoopProgress;
}

export interface LoopProgress {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
}

export interface ConsoleLine extends ConsoleText {
  readonly id: string;
  readonly at: Date;
  /** Where the run that wrote this line executes; undefined for the editor's own lines. */
  readonly place?: ExecutionMode;
  readonly network?: NetworkKey;
}

export interface RunSummary {
  readonly runId: string;
  readonly scriptName: string;
  readonly startedAt: Date;
  /** "interrupted": the runner stopped (a crash or a restart) before the run ended. */
  readonly status: RunStatus | "running" | "interrupted";
  readonly steps: number;
  readonly mode: ExecutionMode;
  readonly network: NetworkKey;
  /** For runner runs: the exact script and trigger, so an interrupted run can be resumed. */
  readonly resume?: { readonly graph: Graph; readonly triggerId: string };
  /**
   * For runner runs listed from the runner (after a reload, or started by a schedule): which saved
   * script and trigger, and the chain it ran on. It resumes from the open copy of that script.
   */
  readonly restored?: {
    readonly scriptId: string;
    readonly triggerId: string;
    readonly chain: ChainKey;
  };
}

/** Forgets the runner's runs, after the development vault reset removed them. Simulations stay. */
export function forgetRunnerRuns(): void {
  useRunStore.setState(({ history }) => ({
    history: history.filter((run) => run.mode === "simulation"),
  }));
}

/** Where the runner runs scripts; simulations stay in the browser. */
export const RUNNER_MODES = ["fork", "testnet", "mainnet"] as const;
export type RunnerMode = (typeof RUNNER_MODES)[number];

/** A run as the runner lists it (GET /api/v1/runs). */
export interface RunnerRun {
  readonly id: string;
  readonly scriptId: string;
  readonly scriptName: string;
  readonly mode: string;
  readonly chain: string | null;
  readonly triggerId: string;
  readonly steps: number;
  readonly status: RunStatus | "running" | "interrupted";
  readonly startedAt: number;
}

/**
 * Adds the runner's runs this tab does not know, newest first. Runs this tab follows keep their
 * live entry; runs from before the runner recorded their chain are left out.
 */
export function addRunnerRuns(runs: readonly RunnerRun[]): void {
  useRunStore.setState(({ history }) => {
    const known = new Set(history.map((run) => run.runId));
    const added = runs.flatMap((run): RunSummary[] => {
      const network = run.chain === null ? undefined : networkOfChain(run.chain);
      const mode = RUNNER_MODES.find((known) => known === run.mode);
      // The network's version for that mode is the chain it ran on.
      const chain =
        network === undefined || mode === undefined ? undefined : versionOf(network.key, mode);
      if (known.has(run.id) || network === undefined || mode === undefined || chain === undefined) {
        return [];
      }
      return [
        {
          runId: run.id,
          scriptName: run.scriptName,
          startedAt: new Date(run.startedAt),
          status: run.status,
          steps: run.steps,
          mode,
          network: network.key,
          restored: { scriptId: run.scriptId, triggerId: run.triggerId, chain },
        },
      ];
    });
    if (added.length === 0) {
      return {};
    }
    return {
      history: [...history, ...added]
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
        .slice(0, MAX_HISTORY),
    };
  });
}

export interface RunState {
  readonly running: boolean;
  readonly nodes: ReadonlyMap<string, NodeRun>;
  /** Wires into the block that is running now. */
  readonly activeEdges: ReadonlySet<string>;
  /** Exec wires followed so far in this run. */
  readonly doneEdges: ReadonlySet<string>;
  /** Exec wires whose source fired them, followed or not (a loop fires Completed up front). */
  readonly firedEdges: ReadonlySet<string>;
  readonly lines: readonly ConsoleLine[];
  readonly history: readonly RunSummary[];
  readonly wallets: readonly WalletView[];
}

const MAX_LINES = 2_000;
const MAX_HISTORY = 20;
export const STEP_DELAY_MS = 300;

export const useRunStore = create<RunState>(() => ({
  running: false,
  nodes: new Map(),
  activeEdges: new Set(),
  doneEdges: new Set(),
  firedEdges: new Set(),
  lines: [],
  history: [],
  wallets: walletViews(),
}));

type Trace = Pick<RunState, "nodes" | "activeEdges" | "doneEdges" | "firedEdges">;

/** How an event changes what the canvas shows. Pure, so it can be tested without a canvas. */
export function traceEvent(trace: Trace, event: RunEvent, graph: Graph): Trace {
  const patch = (id: string, change: (old: NodeRun) => NodeRun): ReadonlyMap<string, NodeRun> => {
    const nodes = new Map(trace.nodes);
    nodes.set(id, change(nodes.get(id) ?? { status: "pending", count: 0 }));
    return nodes;
  };
  switch (event.type) {
    case "node:start": {
      const into = graph.edges.filter((edge) => edge.to.node === event.nodeId);
      const isData = (edge: GraphEdge): boolean => {
        const source = graph.nodes.find((node) => node.id === edge.from.node);
        const pin = source && pinsOf(source).outputs[edge.from.pin];
        return pin !== undefined && !isExecPin(pin);
      };
      const followed = into.filter((edge) => trace.firedEdges.has(edge.id)).map(({ id }) => id);
      return {
        nodes: patch(event.nodeId, ({ count }) => ({
          status: "running",
          count: count + 1,
          inputs: event.inputs,
        })),
        activeEdges: new Set([...followed, ...into.filter(isData).map(({ id }) => id)]),
        doneEdges: new Set([...trace.doneEdges, ...followed]),
        firedEdges: trace.firedEdges,
      };
    }
    case "node:evaluated":
      return {
        ...trace,
        nodes: patch(event.nodeId, ({ count }) => ({
          status: "success",
          count: count + 1,
          outputs: event.outputs,
        })),
      };
    case "node:success": {
      const followed = graph.edges.filter(
        (edge) => edge.from.node === event.nodeId && event.next.includes(edge.from.pin),
      );
      return {
        ...trace,
        nodes: patch(event.nodeId, (old) => ({
          ...old,
          status: "success",
          outputs: event.outputs,
        })),
        firedEdges: new Set([...trace.firedEdges, ...followed.map(({ id }) => id)]),
      };
    }
    case "node:error":
      return {
        ...trace,
        nodes: patch(event.nodeId, (old) => ({
          ...old,
          status: "error",
          error: event.error.message,
        })),
      };
    case "loop:item": {
      const { total, succeeded, failed } = event;
      return {
        ...trace,
        nodes: patch(event.nodeId, (old) => ({ ...old, progress: { total, succeeded, failed } })),
      };
    }
    case "run:finished": {
      const nodes = new Map(
        [...trace.nodes].filter(([, run]) => run.status !== "pending" && run.status !== "running"),
      );
      return { ...trace, nodes, activeEdges: new Set() };
    }
    default:
      return trace;
  }
}

/** Adds a console line. `place` tags it with where a run executes (scheduled runs). */
export function log(entry: ConsoleText, place?: ExecutionMode, network?: NetworkKey): void {
  const line: ConsoleLine = {
    ...entry,
    id: crypto.randomUUID(),
    at: new Date(),
    ...(place === undefined ? {} : { place }),
    ...(network === undefined ? {} : { network }),
  };
  useRunStore.setState(({ lines }) => ({ lines: [...lines, line].slice(-MAX_LINES) }));
}

export function clearConsole(): void {
  useRunStore.setState({ lines: [] });
}

/** Forgets run results, e.g. when another script is opened. */
export function resetTrace(): void {
  useRunStore.setState({
    nodes: new Map(),
    activeEdges: new Set(),
    doneEdges: new Set(),
    firedEdges: new Set(),
  });
}

let simulator: Simulator = createWorkerSimulator();

/** Replaces the Web Worker, which unit tests do not have. */
export function setSimulator(replacement: Simulator): void {
  simulator = replacement;
}

/** Every impure block, shown as pending until it runs. */
function pendingNodes(graph: Graph): Map<string, NodeRun> {
  const withExec = new Set(
    graph.nodes.filter((node) => isTriggerNode(node)).map((node) => node.id),
  );
  // Follow wires forward from the triggers; pure blocks have no incoming path from them.
  const stack = [...withExec];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    for (const edge of graph.edges) {
      if (edge.from.node === id && !withExec.has(edge.to.node)) {
        withExec.add(edge.to.node);
        stack.push(edge.to.node);
      }
    }
  }
  return new Map([...withExec].map((id) => [id, { status: "pending", count: 0 }]));
}

export interface PreparedRun {
  readonly graph: Graph;
  readonly triggerId: string;
}

/** Checks the open script can run and picks its trigger. Returns why not, as text. */
export function prepareRun(preferredTrigger?: string): PreparedRun | string {
  if (useRunStore.getState().running) {
    return "A run is already in progress.";
  }
  const { hasErrors } = validateNow();
  if (hasErrors) {
    return "Fix the errors marked on the canvas first.";
  }
  const graph = useDocStore.getState().doc;
  const triggers = graph.nodes.filter(isTriggerNode);
  const trigger = triggers.find((node) => node.id === preferredTrigger) ?? triggers[0];
  if (trigger === undefined) {
    return "Add a trigger first, such as On Run.";
  }
  return { graph, triggerId: trigger.id };
}

export interface RunHandle {
  /** One event of this run, from the worker or the runner. */
  readonly event: (event: RunEvent) => void;
  /** The run is over; `wallets` are the simulated balances afterwards. */
  readonly finish: (status: RunStatus, wallets?: readonly WalletView[]) => void;
}

/** Shows a run starting, and returns how to feed it events. Both kinds of runs use this. */
export function beginRun(
  graph: Graph,
  runId: string,
  mode: RunSummary["mode"],
  resume?: RunSummary["resume"],
): RunHandle {
  const titles = new Map(graph.nodes.map((node) => [node.id, titleOf(node)]));
  const network = scriptNetwork(graph);
  const summary: RunSummary = {
    runId,
    scriptName: graph.name,
    startedAt: new Date(),
    status: "running",
    steps: 0,
    mode,
    network,
    ...(resume === undefined ? {} : { resume }),
  };
  useRunStore.setState(({ history }) => ({
    running: true,
    nodes: pendingNodes(graph),
    activeEdges: new Set(),
    doneEdges: new Set(),
    firedEdges: new Set(),
    // A resumed run moves to the top instead of being listed twice.
    history: [summary, ...history.filter((run) => run.runId !== runId)].slice(0, MAX_HISTORY),
  }));
  const updateSummary = (change: (old: RunSummary) => RunSummary): void => {
    useRunStore.setState(({ history }) => ({
      history: history.map((run) => (run.runId === runId ? change(run) : run)),
    }));
  };
  return {
    event: (event) => {
      const text = describeEvent(event, (id) => titles.get(id) ?? id, mode, network);
      const line: ConsoleLine[] =
        text === undefined
          ? []
          : [
              {
                ...text,
                id: `${runId}:${String(event.seq)}`,
                // A simulation runs on a virtual clock (a schedule's next time, delays skipped):
                // the console shows when each line came, so it reads in order with the rest.
                at: mode === "simulation" ? new Date() : new Date(event.at),
                place: mode,
                network,
              },
            ];
      useRunStore.setState((state) => ({
        ...traceEvent(state, event, graph),
        lines: line.length === 0 ? state.lines : [...state.lines, ...line].slice(-MAX_LINES),
      }));
      if (event.type === "node:start") {
        updateSummary((run) => ({ ...run, steps: run.steps + 1 }));
      }
    },
    finish: (status, wallets) => {
      useRunStore.setState({ running: false, ...(wallets === undefined ? {} : { wallets }) });
      updateSummary((run) => ({ ...run, status }));
    },
  };
}

/**
 * Simulates the open script. `wallets` are the runner's wallets, so a script that names them can be
 * simulated too. Returns why it could not start.
 */
export function startSimulation(
  preferredTrigger?: string,
  wallets: readonly WalletRef[] = [],
): string | undefined {
  const prepared = prepareRun(preferredTrigger);
  if (typeof prepared === "string") {
    return prepared;
  }
  const { graph, triggerId } = prepared;
  const runId = newId("run");
  const handle = beginRun(graph, runId, "simulation");
  simulator.start({ runId, graph, triggerId, stepDelayMs: STEP_DELAY_MS, wallets }, (message) => {
    if (message.type === "finished") {
      handle.finish(message.status, message.wallets);
    } else {
      handle.event(message.event);
    }
  });
  return undefined;
}

export function stopSimulation(): void {
  simulator.stop();
}
