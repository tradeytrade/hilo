import { pin } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { defineNode, type NodeDefinition } from "./define-node";
import { HiloError } from "./errors";
import { InMemoryJournal } from "./journal";
import { KillSwitch } from "./kill-switch";
import type { RunOptions } from "./run-graph";
import {
  ManualClock,
  exec,
  makeGraph,
  nodeBase,
  ofType,
  settle,
  start,
  type Harness,
} from "./testing/harness";

type Work = (index: number, signal: AbortSignal) => Promise<void> | void;

/** A loop of `count` items whose settings the test chooses. */
function loopNode(atOnce: number, onFailure: "stop" | "continue"): NodeDefinition {
  return defineNode({
    ...nodeBase,
    type: "items",
    title: "Items",
    inputs: { exec, count: pin.number() },
    outputs: {
      each: exec,
      done: exec,
      index: pin.number({ optional: true }),
      ok: pin.number({ optional: true }),
      bad: pin.number({ optional: true }),
    },
    flow: {
      kind: "loop",
      body: "each",
      completed: "done",
      settings: () => ({ atOnce, onFailure }),
      counts: { succeeded: "ok", failed: "bad" },
    },
    run: ({ inputs }) => ({
      outputs: { index: undefined, ok: undefined, bad: undefined },
      iterations: Array.from({ length: inputs.count }, (_, index) => ({
        index,
        ok: undefined,
        bad: undefined,
      })),
    }),
  });
}

/** Does the test's work for an item, then gives its index. */
function workNode(work: Work, sideEffect: "none" | "onchain-write" = "none"): NodeDefinition {
  return defineNode({
    ...nodeBase,
    type: "work",
    title: "Work",
    inputs: { exec, index: pin.number() },
    outputs: { exec, echo: pin.number() },
    sideEffect,
    run: async ({ inputs, ctx }) => {
      await work(inputs.index, ctx.signal);
      return { outputs: { echo: inputs.index } };
    },
  });
}

const SCRIPT = (count: number) =>
  makeGraph(
    [
      ["s", "start"],
      ["l", "items", { count }],
      ["w", "work"],
      ["x", "log"],
      ["d", "log"],
    ],
    ["s>l", "l.each>w", "l.index>w.index", "w>x", "w.echo>x.text", "l.done>d", "l.ok>d.text"],
  );

function runItems(
  settings: { atOnce: number; onFailure: "stop" | "continue" },
  count: number,
  work: Work,
  options: Partial<RunOptions> = {},
): Harness {
  return start(SCRIPT(count), {
    nodes: [loopNode(settings.atOnce, settings.onFailure), workNode(work)],
    ...options,
  });
}

const messages = ({ events }: Harness): string[] =>
  ofType(events, "log").map((event) => event.message);

/** Work that each item finishes when the test says so. */
function gates(count: number): { open: (() => void)[]; wait: (index: number) => Promise<void> } {
  const open: (() => void)[] = [];
  const doors = Array.from(
    { length: count },
    (_, i) =>
      new Promise<void>((resolve) => {
        open[i] = resolve;
      }),
  );
  return { open, wait: async (index) => doors[index] };
}

describe("a loop that goes on after failures", () => {
  const settings = { atOnce: 1, onFailure: "continue" } as const;

  it("counts what failed and runs the rest", async () => {
    const run = runItems(settings, 3, (index) => {
      if (index === 1) {
        throw new Error("No luck.");
      }
    });
    expect(await run.result).toMatchObject({ status: "succeeded" });
    expect(messages(run)).toEqual(["0", "2", "2"]);
    expect(ofType(run.events, "loop:item")).toMatchObject([
      { index: 0, total: 3, succeeded: 1, failed: 0 },
      { index: 1, total: 3, succeeded: 1, failed: 1, error: { message: "No luck.", nodeId: "w" } },
      { index: 2, total: 3, succeeded: 2, failed: 1 },
    ]);
  });

  it("does not try a failed item again after a resume", async () => {
    const journal = new InMemoryJournal();
    const tried: number[] = [];
    const work: Work = (index) => {
      tried.push(index);
      if (index === 0) {
        throw new Error("No luck.");
      }
      if (index === 2 && tried.filter((each) => each === 2).length === 1) {
        throw new HiloError("rpc", "Lost the node.", { outcomeUnknown: true });
      }
    };
    expect(await runItems(settings, 4, work, { journal }).result).toMatchObject({
      status: "failed",
      error: { message: "Lost the node." },
    });
    const resumed = runItems(settings, 4, work, { journal });
    expect(await resumed.result).toMatchObject({ status: "succeeded" });
    // Item 0 stays failed, item 1 is not repeated, item 2 is finished, item 3 runs for the first time.
    expect(tried).toEqual([0, 1, 2, 2, 3]);
    expect(ofType(resumed.events, "loop:item").at(-1)).toMatchObject({ succeeded: 3, failed: 1 });
  });

  it("stops for the kill switch, and when a transaction may still land", async () => {
    const killSwitch = new KillSwitch();
    const tried: number[] = [];
    const killed = runItems(
      settings,
      3,
      (index) => {
        tried.push(index);
        killSwitch.trip("Enough.");
        throw new Error("No luck.");
      },
      { killSwitch },
    );
    expect((await killed.result).status).toBe("killed");
    expect(tried).toEqual([0]);

    const unknown = runItems(settings, 3, () => {
      throw new HiloError("rpc", "Lost the node.", { outcomeUnknown: true });
    });
    expect((await unknown.result).error?.message).toBe("Lost the node.");
    expect(ofType(unknown.events, "loop:item")).toHaveLength(0);
  });

  it("treats a step that timed out after sending as unknown", async () => {
    const timer = new ManualClock();
    const sender = defineNode({
      ...nodeBase,
      type: "work",
      title: "Work",
      inputs: { exec, index: pin.number() },
      outputs: { exec, echo: pin.number() },
      sideEffect: "onchain-write",
      timeoutMs: 1_000,
      run: async ({ ctx }) => {
        const [from, to] = await ctx.wallets.list();
        await ctx.chain.approve({
          owner: from!,
          spender: to!.address as `0x${string}`,
          amount: await ctx.wallets.balanceOf(from!.address, {
            family: "evm",
            chainId: 84532,
            address: "native",
            symbol: "ETH",
            decimals: 18,
          }),
          chain: ctx.defaults.chain,
          confirmations: 1,
        });
        return new Promise(() => undefined); // waits for a receipt that never comes
      },
    });
    const run = start(SCRIPT(3), { nodes: [loopNode(1, "continue"), sender], timer });
    for (let i = 0; i < 20 && run.world.txCount === 0; i += 1) {
      await settle();
    }
    await settle();
    await timer.advance(1_000);
    expect((await run.result).error).toMatchObject({ code: "timeout", outcomeUnknown: true });
    expect(run.world.txCount).toBe(1);
  });
});

describe("a parallel loop", () => {
  it("runs at most the configured number at once", async () => {
    const { open, wait } = gates(5);
    let running = 0;
    let most = 0;
    const run = runItems({ atOnce: 2, onFailure: "stop" }, 5, async (index) => {
      running += 1;
      most = Math.max(most, running);
      await wait(index);
      running -= 1;
    });
    for (const gate of open) {
      await settle();
      gate();
    }
    expect((await run.result).status).toBe("succeeded");
    expect(most).toBe(2);
  });

  it("gives each item its own values, whatever order they end in", async () => {
    const { open, wait } = gates(3);
    const run = runItems({ atOnce: 3, onFailure: "stop" }, 3, wait);
    await settle();
    for (const index of [2, 0, 1]) {
      open[index]?.();
      await settle();
    }
    await run.result;
    expect(messages(run)).toEqual(["2", "0", "1", "3"]);
  });

  it("lets running items finish when one fails, and starts no more", async () => {
    const { open, wait } = gates(4);
    const finished: number[] = [];
    const run = runItems({ atOnce: 2, onFailure: "stop" }, 4, async (index) => {
      await wait(index);
      if (index === 0) {
        throw new Error("No luck.");
      }
      finished.push(index);
    });
    await settle();
    open[0]?.();
    await settle();
    open[1]?.();
    expect(await run.result).toMatchObject({ status: "failed", error: { message: "No luck." } });
    expect(finished).toEqual([1]);
    expect(messages(run)).toEqual(["1"]);
  });

  it("resumes with each item where it was", async () => {
    const journal = new InMemoryJournal();
    const tried: number[] = [];
    let first = true;
    const work: Work = (index) => {
      tried.push(index);
      if (first && index === 1) {
        throw new Error("No luck.");
      }
    };
    expect(
      (await runItems({ atOnce: 3, onFailure: "stop" }, 3, work, { journal }).result).status,
    ).toBe("failed");
    first = false;
    const resumed = runItems({ atOnce: 3, onFailure: "stop" }, 3, work, { journal });
    expect((await resumed.result).status).toBe("succeeded");
    expect(tried).toEqual([0, 1, 2, 1]);
  });

  it("refuses a block outside that reads a value from inside", async () => {
    const graph = makeGraph(
      [
        ["s", "start"],
        ["l", "items", { count: 2 }],
        ["w", "work"],
        ["d", "log"],
      ],
      ["s>l", "l.each>w", "l.index>w.index", "l.done>d", "w.echo>d.text"],
    );
    const nodes = [loopNode(2, "stop"), workNode(() => undefined)];
    expect(await start(graph, { nodes }).result).toMatchObject({
      status: "failed",
      error: { code: "invalid-graph", message: /runs inside a parallel Items/ },
    });
  });

  it("stops starting items after a Stop, and ends the run", async () => {
    const graph = makeGraph(
      [
        ["s", "start"],
        ["l", "items", { count: 5 }],
        ["w", "work"],
        ["x", "stop"],
        ["d", "log"],
      ],
      ["s>l", "l.each>w", "l.index>w.index", "w>x", "l.done>d"],
    );
    const tried: number[] = [];
    const work = workNode((index) => {
      tried.push(index);
    });
    const run = start(graph, { nodes: [loopNode(2, "stop"), work] });
    expect((await run.result).status).toBe("succeeded");
    expect(tried).toEqual([0, 1]);
    expect(messages(run)).toEqual([]);
  });
});
