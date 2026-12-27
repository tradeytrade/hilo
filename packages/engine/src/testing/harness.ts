import { GraphSchema, pin, type Graph, type GraphInput } from "@hilo/graph";
import { z } from "zod";
import { raceAbort, type Clock } from "../clock";
import { createRegistry, defineNode, type NodeDefinition } from "../define-node";
import type { RunEvent } from "../events";
import { runGraph, type RunOptions, type RunResult } from "../run-graph";
import { SimulatedWorld } from "../sim/simulated-world";

/** Time that only moves when a test says so. */
export class ManualClock implements Clock {
  #now = 0;
  #sleepers: { at: number; wake: () => void }[] = [];

  now(): number {
    return this.#now;
  }

  sleep(ms: number, signal: AbortSignal): Promise<void> {
    const entry = { at: this.#now + ms, wake: (): void => undefined };
    const slept = new Promise<void>((resolve) => {
      entry.wake = resolve;
    });
    this.#sleepers.push(entry);
    return raceAbort(slept, signal).finally(() => {
      this.#sleepers = this.#sleepers.filter((sleeper) => sleeper !== entry);
    });
  }

  get sleeping(): number {
    return this.#sleepers.length;
  }

  async advance(ms: number): Promise<void> {
    this.#now += ms;
    for (const sleeper of this.#sleepers) {
      if (sleeper.at <= this.#now) {
        sleeper.wake();
      }
    }
    await settle();
  }
}

/** Lets pending promise callbacks run. */
export async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

const exec = pin.exec();
const none = z.object({});
const base = { title: "", category: "test", description: "", example: "", config: none };

/** Minimal nodes, so engine tests do not depend on the real catalog. */
export function testNodes(): NodeDefinition[] {
  return [
    defineNode({
      ...base,
      type: "start",
      title: "Start",
      inputs: {},
      outputs: { exec },
      run: () => ({ outputs: {} }),
    }),
    defineNode({
      ...base,
      type: "log",
      title: "Log",
      inputs: { exec, text: pin.string({ defaultValue: "" }) },
      outputs: { exec },
      run: ({ inputs, ctx }) => {
        ctx.log("info", inputs.text);
        return { outputs: {} };
      },
    }),
    defineNode({
      ...base,
      type: "branch",
      title: "Branch",
      inputs: { exec, when: pin.boolean() },
      outputs: { yes: exec, no: exec },
      run: ({ inputs }) => ({ outputs: {}, next: inputs.when ? "yes" : "no" }),
    }),
    defineNode({
      ...base,
      type: "seq",
      title: "Sequence",
      inputs: { exec },
      outputs: { a: exec, b: exec },
      flow: { kind: "all" },
      run: () => ({ outputs: {} }),
    }),
    defineNode({
      ...base,
      type: "loop",
      title: "Loop",
      inputs: { exec, count: pin.number() },
      outputs: { each: exec, done: exec, index: pin.number() },
      flow: { kind: "loop", body: "each", completed: "done" },
      run: ({ inputs }) => ({
        outputs: { index: inputs.count },
        iterations: Array.from({ length: inputs.count }, (_, index) => ({ index })),
      }),
    }),
    defineNode({
      ...base,
      type: "stop",
      title: "Stop",
      inputs: { exec, fail: pin.boolean({ defaultValue: false }) },
      outputs: {},
      run: ({ inputs }) => ({
        outputs: {},
        stop: { status: inputs.fail ? "failed" : "succeeded", reason: "Stopped on purpose." },
      }),
    }),
    defineNode({
      ...base,
      type: "delay",
      title: "Delay",
      inputs: { exec, ms: pin.number() },
      outputs: { exec },
      timeoutMs: null,
      run: async ({ inputs, ctx }) => {
        await ctx.clock.sleep(inputs.ms, ctx.signal);
        return { outputs: {} };
      },
    }),
    defineNode({
      ...base,
      type: "pay",
      title: "Pay",
      sideEffect: "onchain-write",
      inputs: { exec, amount: pin.amount() },
      outputs: { exec, tx: pin.txHash() },
      run: async ({ inputs, ctx }) => {
        const [from, to] = await ctx.wallets.list();
        if (from === undefined || to === undefined) {
          throw new Error("The test world needs two wallets.");
        }
        const tx = await ctx.chain.transfer({
          from,
          to: to.address,
          amount: inputs.amount,
          chain: ctx.defaults.chain,
          confirmations: 1,
        });
        return { outputs: { tx } };
      },
    }),
    defineNode({
      ...base,
      type: "setVar",
      title: "Set",
      inputs: { exec, value: pin.number() },
      outputs: { exec },
      run: ({ inputs, ctx }) => {
        ctx.vars.set("x", { type: "number", value: inputs.value });
        return { outputs: {} };
      },
    }),
    defineNode({
      ...base,
      type: "getVar",
      title: "Get",
      inputs: {},
      outputs: { value: pin.number({ optional: true }) },
      run: ({ ctx }) => {
        const typed = ctx.vars.get("x");
        return { outputs: { value: typed?.type === "number" ? typed.value : undefined } };
      },
    }),
  ];
}

export type NodeDef = [
  id: string,
  type: string,
  literals?: GraphInput["nodes"][number]["literals"],
];

/** Builds a graph. Wires are written "from.pin>to.pin", or "from>to" for exec to exec. */
export function makeGraph(nodes: NodeDef[], wires: string[]): Graph {
  const end = (text: string): { node: string; pin: string } => {
    const [node = "", pinId = "exec"] = text.split(".");
    return { node, pin: pinId };
  };
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "script",
    name: "Test",
    settings: {},
    nodes: nodes.map(([id, type, literals = {}]) => ({
      id,
      type,
      position: { x: 0, y: 0 },
      literals,
    })),
    edges: wires.map((wire, i) => {
      const [from = "", to = ""] = wire.split(">");
      return { id: `e${String(i)}`, from: end(from), to: end(to) };
    }),
  });
}

export interface Harness {
  readonly events: RunEvent[];
  readonly result: Promise<RunResult>;
  readonly world: SimulatedWorld;
}

export function start(
  graph: Graph,
  options: Partial<RunOptions> & { world?: SimulatedWorld; nodes?: NodeDefinition[] } = {},
): Harness {
  const { world = new SimulatedWorld(), nodes = [], ...rest } = options;
  const events: RunEvent[] = [];
  const result = runGraph({
    runId: "run1",
    graph,
    registry: createRegistry([...testNodes(), ...nodes]),
    triggerId: "s",
    mode: "simulation",
    host: world,
    random: () => 0,
    onEvent: (event) => {
      events.push(event);
    },
    ...rest,
  });
  return { events, result, world };
}

/** Node IDs in the order they started. */
export function order(events: readonly RunEvent[]): string[] {
  return events.flatMap((event) => (event.type === "node:start" ? [event.nodeId] : []));
}

export function ofType<T extends RunEvent["type"]>(
  events: readonly RunEvent[],
  type: T,
): Extract<RunEvent, { type: T }>[] {
  return events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
}

export { base as nodeBase, exec };
