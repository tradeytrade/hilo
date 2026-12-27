import { encodeValue, nativeToken, parseAmount, pin } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { defineDynamicNode, defineNode, type NodeDefinition } from "./define-node";
import { HiloError, RetryableError } from "./errors";
import { InMemoryJournal } from "./journal";
import { KillSwitch } from "./kill-switch";
import { SimulatedWorld } from "./sim/simulated-world";
import {
  ManualClock,
  exec,
  makeGraph,
  nodeBase,
  ofType,
  order,
  settle,
  start,
} from "./testing/harness";

const ETH = nativeToken("base-sepolia");
const TENTH = encodeValue({ type: "amount", value: parseAmount("0.1", ETH) }).value;
const PAY = { amount: JSON.parse(JSON.stringify(TENTH)) as never };

/** A node whose behavior a test supplies. */
function custom(
  run: Parameters<typeof defineNode>[0]["run"],
  extra: { sideEffect?: "onchain-write" | "external"; timeoutMs?: number | null } = {},
): NodeDefinition {
  return defineNode({
    ...nodeBase,
    type: "custom",
    title: "Custom",
    inputs: { exec },
    outputs: { exec },
    ...extra,
    run: async (args) => {
      await run(args);
      return { outputs: {} };
    },
  });
}

const CUSTOM = makeGraph(
  [
    ["s", "start"],
    ["c", "custom"],
  ],
  ["s>c"],
);

describe("ordering and flow", () => {
  it("runs a chain in order and numbers events without gaps", async () => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["a", "log"],
          ["b", "log"],
        ],
        ["s>a", "a>b"],
      ),
    );
    expect(await result).toMatchObject({ status: "succeeded" });
    expect(order(events)).toEqual(["s", "a", "b"]);
    expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => i));
    expect(events[0]?.type).toBe("run:started");
    expect(events.at(-1)).toMatchObject({ type: "run:finished", status: "succeeded" });
  });

  it.each([
    [true, "y"],
    [false, "n"],
  ])("branches on %s", async (when, expected) => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["b", "branch", { when }],
          ["y", "log"],
          ["n", "log"],
        ],
        ["s>b", "b.yes>y", "b.no>n"],
      ),
    );
    await result;
    expect(order(events)).toEqual(["s", "b", expected]);
  });

  it("finishes each sequence chain before the next, with distinct step keys for shared nodes", async () => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["q", "seq"],
          ["a", "log"],
          ["z", "log"],
        ],
        ["s>q", "q.a>a", "a>z", "q.b>z"],
      ),
    );
    await result;
    expect(order(events)).toEqual(["s", "q", "a", "z", "z"]);
    const keys = ofType(events, "node:start").map((event) => event.stepKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("nests loops, ending each body where its chain ends", async () => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["o", "loop", { count: 2 }],
          ["i", "loop", { count: 2 }],
          ["x", "log"],
          ["d", "log"],
        ],
        ["s>o", "o.each>i", "i.each>x", "i.index>x.text", "o.done>d"],
      ),
    );
    await result;
    expect(order(events)).toEqual(["s", "o", "i", "x", "x", "i", "x", "x", "d"]);
    expect(ofType(events, "log").map((event) => event.message)).toEqual(["0", "1", "0", "1", ""]);
    const keys = ofType(events, "node:start").map((event) => event.stepKey);
    expect(keys).toContain("x@o#1/i#0");
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps step keys apart even when block IDs contain separators", async () => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["l", "loop", { count: 1 }],
          ["x", "log"],
          ["x@l#0", "log"],
        ],
        ["s>l", "l.each>x", "l.done>x@l#0"],
      ),
    );
    await result;
    const keys = ofType(events, "node:start").map((event) => event.stepKey);
    expect(new Set(keys).size).toBe(4);
  });

  it("skips a loop that has no iterations and still completes", async () => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["l", "loop", { count: 0 }],
          ["x", "log"],
          ["d", "log"],
        ],
        ["s>l", "l.each>x", "l.done>d"],
      ),
    );
    await result;
    expect(order(events)).toEqual(["s", "l", "d"]);
  });

  it.each([
    [["q", "seq"], "q.a"],
    [["q", "loop", { count: 3 }], "q.each"],
  ] as const)("stops the whole run from inside a nested chain", async (node, out) => {
    const { events, result } = start(
      makeGraph(
        [["s", "start"], [...node], ["x", "stop"], ["n", "log"]],
        ["s>q", `${out}>x`, node[1] === "seq" ? "q.b>n" : "q.done>n"],
      ),
    );
    expect((await result).status).toBe("succeeded");
    expect(order(events)).toEqual(["s", "q", "x"]);
  });

  it("can stop as failed", async () => {
    const { result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["x", "stop", { fail: true }],
        ],
        ["s>x"],
      ),
    );
    expect(await result).toMatchObject({
      status: "failed",
      error: { code: "stopped", message: "Stopped on purpose." },
    });
  });
});

describe("data", () => {
  it("pulls pure nodes fresh for each step, but once within a step", async () => {
    let calls = 0;
    const counter = defineNode({
      ...nodeBase,
      type: "counter",
      title: "Counter",
      inputs: {},
      outputs: { n: pin.number() },
      run: () => {
        calls += 1;
        return { outputs: { n: calls } };
      },
    });
    const pair = defineNode({
      ...nodeBase,
      type: "pair",
      title: "Pair",
      inputs: { exec, a: pin.number(), b: pin.number() },
      outputs: { exec },
      run: ({ inputs, ctx }) => {
        ctx.log("info", `${String(inputs.a)},${String(inputs.b)}`);
        return { outputs: {} };
      },
    });
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["l", "loop", { count: 2 }],
          ["c", "counter"],
          ["p", "pair"],
        ],
        ["s>l", "l.each>p", "c.n>p.a", "c.n>p.b"],
      ),
      { nodes: [counter, pair] },
    );
    await result;
    expect(ofType(events, "log").map((event) => event.message)).toEqual(["1,1", "2,2"]);
    expect(ofType(events, "node:evaluated")).toHaveLength(2);
  });

  it("converts values on the wire and shares variables between steps", async () => {
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["v", "setVar", { value: 7 }],
          ["g", "getVar"],
          ["x", "log"],
        ],
        ["s>v", "v>x", "g.value>x.text"],
      ),
    );
    await result;
    expect(ofType(events, "log")[0]?.message).toBe("7");
  });

  it("explains a value that is not there yet", async () => {
    const { result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["g", "getVar"],
          ["x", "log"],
        ],
        ["s>x", "g.value>x.text"],
      ),
    );
    expect(await result).toMatchObject({
      status: "failed",
      error: { code: "value-unset", nodeId: "x", message: /needs a value from Get/ },
    });
  });

  it("leaves an optional input empty when its source has no value", async () => {
    const maybe = defineNode({
      ...nodeBase,
      type: "maybe",
      title: "Maybe",
      inputs: { exec, n: pin.number({ optional: true }) },
      outputs: { exec },
      run: ({ inputs, ctx }) => {
        ctx.log("info", String(inputs.n));
        return { outputs: {} };
      },
    });
    const { events, result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["g", "getVar"],
          ["m", "maybe"],
        ],
        ["s>m", "g.value>m.n"],
      ),
      { nodes: [maybe] },
    );
    await result;
    expect(ofType(events, "log")[0]?.message).toBe("undefined");
  });

  it.each([
    ["nothing", {}, /did not produce/],
    ["the wrong type", { n: "x" }, /invalid/],
    ["a malformed amount", { n: 1, a: 5 }, /invalid/],
    ["a bigint", { n: 1n }, /invalid/],
  ])("rejects a node that outputs %s", async (_, outputs, message) => {
    const bad = defineDynamicNode({
      ...nodeBase,
      type: "bad",
      title: "Bad",
      pins: () => ({
        inputs: { exec },
        outputs: { exec, n: pin.number(), a: pin.amount({ optional: true }) },
      }),
      run: () => ({ outputs: outputs as never }),
    });
    const { result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["b", "bad"],
        ],
        ["s>b"],
      ),
      { nodes: [bad] },
    );
    expect(await result).toMatchObject({ error: { code: "bad-output", message } });
  });

  it("rejects a node that fires an exec output it does not have", async () => {
    const bad = defineDynamicNode({
      ...nodeBase,
      type: "custom",
      title: "Bad",
      pins: () => ({ inputs: { exec }, outputs: { exec } }),
      run: () => ({ outputs: {}, next: ["ghost"] }),
    });
    expect(await start(CUSTOM, { nodes: [bad] }).result).toMatchObject({
      error: { code: "bad-output", message: /no execution output "ghost"/ },
    });
  });
});

describe("refusing to start", () => {
  it("reports an invalid graph without running anything", async () => {
    const { events, result } = start(makeGraph([["s", "log"]], []));
    expect(await result).toMatchObject({ status: "failed", error: { code: "invalid-graph" } });
    expect(events.map((event) => event.type)).toEqual(["run:invalid", "run:finished"]);
  });

  it("needs an existing trigger", async () => {
    expect(
      await start(CUSTOM, { nodes: [custom(() => ({ outputs: {} }))], triggerId: "c" }).result,
    ).toMatchObject({ error: { code: "unknown-trigger" } });
  });

  it("keeps mainnet locked", async () => {
    expect(await start(makeGraph([["s", "start"]], []), { mode: "mainnet" }).result).toMatchObject({
      error: { message: /Mainnet is locked/ },
    });
  });

  it("does not start when already cancelled or killed", async () => {
    const controller = new AbortController();
    controller.abort();
    const graph = makeGraph([["s", "start"]], []);
    const cancelled = start(graph, { signal: controller.signal });
    expect((await cancelled.result).status).toBe("cancelled");
    expect(order(cancelled.events)).toEqual([]);

    const killSwitch = new KillSwitch();
    killSwitch.trip("Test emergency.");
    expect(await start(graph, { killSwitch }).result).toMatchObject({
      status: "killed",
      error: { message: "Test emergency." },
    });
  });
});

describe("stopping a run", () => {
  const delayed = makeGraph(
    [
      ["s", "start"],
      ["d", "delay", { ms: 30_000 }],
      ["x", "log"],
    ],
    ["s>d", "d>x"],
  );

  it("waits out a delay on the script clock, beyond the usual step limit", async () => {
    const clock = new ManualClock();
    const { events, result } = start(delayed, { world: new SimulatedWorld({ clock }) });
    await settle();
    await clock.advance(29_999);
    expect(order(events)).toEqual(["s", "d"]);
    await clock.advance(1);
    expect((await result).status).toBe("succeeded");
  });

  it("cancels in the middle of a delay", async () => {
    const clock = new ManualClock();
    const controller = new AbortController();
    const { events, result } = start(delayed, {
      world: new SimulatedWorld({ clock }),
      signal: controller.signal,
    });
    await settle();
    controller.abort();
    expect((await result).status).toBe("cancelled");
    expect(order(events)).toEqual(["s", "d"]);
    await settle();
    expect(clock.sleeping).toBe(0);
  });

  it("kills every run that shares the switch, until it is reset", async () => {
    const killSwitch = new KillSwitch();
    const runs = [1, 2].map((i) =>
      start(delayed, {
        runId: `r${String(i)}`,
        killSwitch,
        world: new SimulatedWorld({ clock: new ManualClock() }),
      }),
    );
    await settle();
    killSwitch.trip();
    killSwitch.trip("ignored: already tripped");
    for (const { result } of runs) {
      expect(await result).toMatchObject({
        status: "killed",
        error: { message: /kill switch was pressed/ },
      });
    }
    killSwitch.reset();
    expect((await start(delayed, { killSwitch }).result).status).toBe("succeeded");
  });

  it("stops a runaway script at the step budget", async () => {
    const { result } = start(
      makeGraph(
        [
          ["s", "start"],
          ["l", "loop", { count: 100 }],
          ["x", "log"],
        ],
        ["s>l", "l.each>x"],
      ),
      { stepBudget: 10 },
    );
    expect(await result).toMatchObject({ status: "failed", error: { code: "step-budget" } });
  });

  it("stops a loop with an empty body when cancelled", async () => {
    const controller = new AbortController();
    const loop = defineNode({
      ...nodeBase,
      type: "custom",
      title: "Loop",
      inputs: { exec },
      outputs: { each: exec, done: exec },
      flow: { kind: "loop", body: "each", completed: "done" },
      run: () => {
        controller.abort();
        return { outputs: {}, iterations: [{}, {}] };
      },
    });
    const { result } = start(CUSTOM, { nodes: [loop], signal: controller.signal });
    expect((await result).status).toBe("cancelled");
  });

  it("is not disturbed by a listener that throws", async () => {
    const { result } = start(makeGraph([["s", "start"]], []), {
      onEvent: () => {
        throw new Error("broken listener");
      },
    });
    expect((await result).status).toBe("succeeded");
  });
});

describe("timeouts", () => {
  it("stops a step that takes too long", async () => {
    const timer = new ManualClock();
    const { result } = start(CUSTOM, {
      timer,
      nodes: [custom(() => new Promise(() => undefined), { timeoutMs: 5_000 })],
    });
    await settle();
    await timer.advance(5_000);
    expect(await result).toMatchObject({
      status: "failed",
      error: { code: "timeout", nodeId: "c", message: /longer than 5 s/ },
    });
  });

  it("does not count the time the user takes to confirm", async () => {
    const timer = new ManualClock();
    let answer: (approved: boolean) => void = () => undefined;
    const world = new SimulatedWorld();
    const { events, result } = start(CUSTOM, {
      timer,
      nodes: [
        custom(
          async ({ ctx }) => {
            await ctx.confirm.request({ title: "Send?", details: { amount: "1 ETH" } });
            return { outputs: {} };
          },
          { timeoutMs: 1_000 },
        ),
      ],
      host: {
        bundles: world.bundles,
        clock: world.clock,
        forStep: (step) => ({
          ...world.forStep(step),
          confirm: {
            request: () =>
              new Promise<boolean>((resolve) => {
                answer = resolve;
              }),
          },
        }),
      },
    });
    await settle();
    await timer.advance(60_000);
    answer(true);
    expect((await result).status).toBe("succeeded");
    expect(ofType(events, "confirm:requested")).toMatchObject([
      { title: "Send?", details: { amount: "1 ETH" }, nodeId: "c" },
    ]);
    expect(ofType(events, "confirm:resolved")).toMatchObject([{ approved: true }]);
  });

  it("ignores what a timed-out step does afterwards, and lets it send nothing", async () => {
    const timer = new ManualClock();
    const world = new SimulatedWorld();
    let release: () => void = () => undefined;
    let late: unknown;
    const { events, result } = start(CUSTOM, {
      timer,
      world,
      nodes: [
        custom(
          async ({ ctx }) => {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            ctx.log("info", "too late");
            await ctx.notify.send("too late").catch((error: unknown) => {
              late = error;
            });
            return { outputs: {} };
          },
          { timeoutMs: 1_000, sideEffect: "external" },
        ),
      ],
    });
    await settle();
    await timer.advance(1_000);
    await result;
    release();
    await settle();
    expect(late).toMatchObject({ code: "timeout" });
    expect(world.notifications).toEqual([]);
    expect(ofType(events, "log")).toEqual([]);
  });
});

describe("retries", () => {
  const flaky = (failures: number, error: () => Error, counter: { calls: number }) =>
    custom(() => {
      counter.calls += 1;
      if (counter.calls <= failures) {
        throw error();
      }
      return { outputs: {} };
    });
  const rpc = (): Error => new RetryableError("The RPC timed out.");

  it("retries transient errors with growing delays", async () => {
    const timer = new ManualClock();
    const counter = { calls: 0 };
    const { events, result } = start(CUSTOM, { timer, nodes: [flaky(2, rpc, counter)] });
    await settle();
    expect(counter.calls).toBe(1);
    await timer.advance(250);
    expect(counter.calls).toBe(2);
    await timer.advance(500);
    expect((await result).status).toBe("succeeded");
    expect(ofType(events, "node:retry").map((event) => event.delayMs)).toEqual([250, 500]);
    expect(order(events)).toEqual(["s", "c"]);
  });

  it("gives up after the last attempt", async () => {
    const counter = { calls: 0 };
    const { result } = start(CUSTOM, {
      nodes: [flaky(99, rpc, counter)],
      retry: { attempts: 2, baseDelayMs: 1 },
    });
    expect(await result).toMatchObject({ error: { code: "rpc", nodeId: "c" } });
    expect(counter.calls).toBe(2);
  });

  it.each([
    ["an ordinary error", () => new Error("boom")],
    ["a non-retryable HiloError", () => new HiloError("insufficient-funds", "Not enough ETH.")],
  ])("does not retry %s", async (_, error) => {
    const counter = { calls: 0 };
    const { result } = start(CUSTOM, { nodes: [flaky(1, error, counter)] });
    expect((await result).status).toBe("failed");
    expect(counter.calls).toBe(1);
  });

  it("reports things thrown that are not errors", async () => {
    const odd = custom(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw "just text";
    });
    expect(await start(CUSTOM, { nodes: [odd] }).result).toMatchObject({
      error: { code: "node-failed", message: "just text" },
    });
  });

  it("never retries once something irreversible has begun", async () => {
    const world = new SimulatedWorld();
    let calls = 0;
    const sender = custom(
      async ({ ctx }) => {
        calls += 1;
        await ctx.notify.send("sent");
        throw rpc();
      },
      { sideEffect: "external" },
    );
    const { result } = start(CUSTOM, { world, nodes: [sender] });
    expect((await result).status).toBe("failed");
    expect(calls).toBe(1);
    expect(world.notifications).toEqual(["sent"]);
  });

  it("does not let a node without declared side effects change anything", async () => {
    const world = new SimulatedWorld();
    const sneaky = custom(async ({ ctx }) => {
      await ctx.notify.send("sneaky");
      return { outputs: {} };
    });
    expect(await start(CUSTOM, { world, nodes: [sneaky] }).result).toMatchObject({
      error: { message: /may not change anything/ },
    });
    expect(world.notifications).toEqual([]);
  });

  it("reuses the inputs of the first attempt", async () => {
    let price = 0;
    let calls = 0;
    const seen: number[] = [];
    const quote = defineNode({
      ...nodeBase,
      type: "quote",
      title: "Quote",
      inputs: {},
      outputs: { n: pin.number() },
      run: () => {
        price += 1;
        return { outputs: { n: price } };
      },
    });
    const buy = defineNode({
      ...nodeBase,
      type: "buy",
      title: "Buy",
      inputs: { exec, n: pin.number() },
      outputs: { exec },
      run: ({ inputs }) => {
        seen.push(inputs.n);
        calls += 1;
        if (calls === 1) {
          throw rpc();
        }
        return { outputs: {} };
      },
    });
    await start(
      makeGraph(
        [
          ["s", "start"],
          ["q", "quote"],
          ["b", "buy"],
        ],
        ["s>b", "q.n>b.n"],
      ),
      { nodes: [quote, buy], retry: { attempts: 2, baseDelayMs: 1 } },
    ).result;
    expect(seen).toEqual([1, 1]);
  });
});

describe("resume", () => {
  const payTwice = makeGraph(
    [
      ["s", "start"],
      ["v", "setVar", { value: 3 }],
      ["l", "loop", { count: 2 }],
      ["p", "pay", PAY],
      ["g", "getVar"],
      ["x", "log"],
    ],
    ["s>v", "v>l", "l.each>p", "l.done>x", "g.value>x.text"],
  );

  /** Fails the run at the nth event of a type, like a crash right there. */
  function crashAt(type: string, count: number): { signal: AbortSignal; see: (t: string) => void } {
    const controller = new AbortController();
    let seen = 0;
    return {
      signal: controller.signal,
      see: (t) => {
        seen += t === type ? 1 : 0;
        if (seen === count && t === type) {
          controller.abort();
        }
      },
    };
  }

  it.each([
    ["node:start", 1],
    ["node:success", 2],
    ["node:start", 4],
    ["tx:submitted", 1],
    ["tx:confirmed", 1],
    ["node:success", 4],
    ["tx:submitted", 2],
    ["tx:confirmed", 2],
    ["node:start", 6],
  ])("after stopping at %s #%d pays exactly twice in total", async (type, count) => {
    const world = new SimulatedWorld();
    const journal = new InMemoryJournal();
    const crash = crashAt(type, count);
    const first = await start(payTwice, {
      world,
      journal,
      signal: crash.signal,
      onEvent: (event) => {
        crash.see(event.type);
      },
    }).result;
    expect(first.status).toBe("cancelled");

    const second = start(payTwice, { world, journal });
    expect((await second.result).status).toBe("succeeded");
    expect(world.txCount).toBe(2);
    expect(world.balance(world.wallets[1]!.address, ETH)).toEqual(parseAmount("1.2", ETH));
    expect(second.events[0]).toMatchObject({ type: "run:started", resumed: true });
    expect(ofType(second.events, "log").at(-1)?.message).toBe("3");
  });

  it("does not run completed steps again, and follows the recorded branch", async () => {
    const journal = new InMemoryJournal();
    let rich = true;
    let asked = 0;
    const isRich = defineNode({
      ...nodeBase,
      type: "isRich",
      title: "Is rich",
      inputs: {},
      outputs: { yes: pin.boolean() },
      run: () => {
        asked += 1;
        return { outputs: { yes: rich } };
      },
    });
    let broken = true;
    const fragile = custom(() => {
      if (broken) {
        throw new Error("crash");
      }
      return { outputs: {} };
    });
    const graph = makeGraph(
      [
        ["s", "start"],
        ["r", "isRich"],
        ["b", "branch"],
        ["c", "custom"],
        ["n", "log"],
      ],
      ["s>b", "r.yes>b.when", "b.yes>c", "b.no>n"],
    );
    const nodes = [isRich, fragile];
    expect((await start(graph, { journal, nodes }).result).status).toBe("failed");
    rich = false;
    broken = false;
    const { events, result } = start(graph, { journal, nodes });
    expect((await result).status).toBe("succeeded");
    expect(asked).toBe(1);
    expect(ofType(events, "node:skipped").map((event) => event.nodeId)).toEqual(["s", "b"]);
    expect(order(events)).toEqual(["c"]);
  });

  it("repeats a loop exactly as first planned, even if its count would change", async () => {
    const journal = new InMemoryJournal();
    let count = 2;
    const counter = defineNode({
      ...nodeBase,
      type: "counter",
      title: "Counter",
      inputs: {},
      outputs: { n: pin.number() },
      run: () => ({ outputs: { n: count } }),
    });
    let broken = true;
    const fragile = custom(() => {
      if (broken) {
        throw new Error("crash");
      }
      return { outputs: {} };
    });
    const graph = makeGraph(
      [
        ["s", "start"],
        ["n", "counter"],
        ["l", "loop"],
        ["c", "custom"],
      ],
      ["s>l", "n.n>l.count", "l.each>c"],
    );
    const nodes = [counter, fragile];
    await start(graph, { journal, nodes }).result;
    count = 50;
    broken = false;
    const { events, result } = start(graph, { journal, nodes });
    await result;
    expect(order(events)).toEqual(["c", "c"]);
  });

  it("replays a recorded stop", async () => {
    const journal = new InMemoryJournal();
    const graph = makeGraph(
      [
        ["s", "start"],
        ["x", "stop", { fail: true }],
      ],
      ["s>x"],
    );
    await start(graph, { journal }).result;
    const again = start(graph, { journal });
    expect((await again.result).error?.code).toBe("stopped");
    expect(order(again.events)).toEqual([]);
  });

  it("refuses to resume a finished run or a changed script", async () => {
    const journal = new InMemoryJournal();
    const graph = makeGraph([["s", "start"]], []);
    await start(graph, { journal }).result;
    expect((await start(graph, { journal }).result).error?.code).toBe("run-finished");

    const other = new InMemoryJournal();
    const nodes = [
      custom(() => {
        throw new Error("crash");
      }),
    ];
    await start(CUSTOM, { journal: other, nodes }).result;
    const changed = { ...CUSTOM, settings: { ...CUSTOM.settings, requireConfirmation: false } };
    expect((await start(changed, { journal: other, nodes }).result).error?.code).toBe(
      "script-changed",
    );
    expect((await start(CUSTOM, { journal: other, nodes, mode: "fork" }).result).error?.code).toBe(
      "script-changed",
    );
    const moved = {
      ...CUSTOM,
      nodes: CUSTOM.nodes.map((node) => ({ ...node, position: { x: 9, y: 9 } })),
    };
    expect((await start(moved, { journal: other, nodes }).result).error?.message).toBe("crash");
  });

  it("fails safely when the journal cannot be written", async () => {
    class BrokenJournal extends InMemoryJournal {
      override startRun(): Promise<void> {
        return Promise.reject(new Error("disk full"));
      }
    }
    const { events, result } = start(CUSTOM, {
      journal: new BrokenJournal(),
      nodes: [custom(() => ({ outputs: {} }))],
    });
    expect(await result).toMatchObject({ status: "failed", error: { message: "disk full" } });
    expect(order(events)).toEqual([]);
  });

  it("detects damaged records and impossible journal writes", async () => {
    class DamagedJournal extends InMemoryJournal {
      override getStep(): ReturnType<InMemoryJournal["getStep"]> {
        return Promise.resolve({
          nodeId: "s",
          startedAt: 0,
          inputs: { n: { type: "number", value: "not a number" } },
        });
      }
    }
    const { result } = start(makeGraph([["s", "start"]], []), { journal: new DamagedJournal() });
    expect(await result).toMatchObject({ error: { code: "bad-value", message: /damaged/ } });
    await expect(
      new InMemoryJournal().completeStep("r", "k", { outputs: {}, next: [], variables: {} }),
    ).rejects.toThrow(/without being started/);
  });
});
