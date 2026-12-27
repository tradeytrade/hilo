import {
  SimulatedWorld,
  runGraph,
  type RunEvent,
  type RunResult,
  type SafetyReport,
  type SimulatedWorldOptions,
} from "@hilo/engine";
import {
  GraphSchema,
  chainRef,
  encodeValue,
  isPure,
  isTrigger,
  nativeToken,
  parseAmount,
  validateGraph,
  type GraphInput,
  type TokenRef,
  type TypedValue,
} from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NODE_CATEGORIES } from "./categories";
import { nodeRegistry } from "./registry";
import { cronError } from "./shared/cron";

describe("blocks that are off on mainnet (ADR-0028 §B5)", () => {
  const issues = (type: string, chainDefault: string) =>
    validateGraph(
      GraphSchema.parse({
        schemaVersion: 1,
        id: "scr",
        name: "S",
        settings: { chainDefault },
        nodes: [
          { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
          { id: "n", type, position: { x: 0, y: 0 } },
        ],
        edges: [{ id: "e", from: { node: "s", pin: "exec" }, to: { node: "n", pin: "exec" } }],
      }),
      nodeRegistry,
    ).filter(({ code }) => code === "mainnet-off");

  it("say so before the script runs, there only", () => {
    const off = nodeRegistry.all().filter(({ type }) => issues(type, "solana").length > 0);
    expect(off.map(({ title }) => title).sort()).toEqual([
      "Bundle",
      "Create Token",
      "Graduate Token",
      "Mint To",
      "Revoke Authority",
    ]);
    expect(issues("action.bundle", "solana")[0]).toMatchObject({
      severity: "error",
      nodeId: "n",
      message: expect.stringMatching(/^Bundle is off on mainnet in this version/) as unknown,
    });
    expect(issues("action.bundle", "solana-fork")).toEqual([]);
  });
});

const ETH = nativeToken("base-sepolia");
const USDC: TokenRef = {
  family: "evm",
  chainId: 84532,
  address: "0x1000000000000000000000000000000000000001",
  symbol: "USDC",
  decimals: 6,
};
const TEST: TokenRef = {
  ...USDC,
  address: "0x2000000000000000000000000000000000000002",
  symbol: "TEST",
  decimals: 18,
};
const SPENDER = "0x3000000000000000000000000000000000000003";

const SOL_MINT = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv";

const lit = (typed: TypedValue): z.core.util.JSONType => z.json().parse(encodeValue(typed).value);
const token = (value: TokenRef) => lit({ type: "token", value });
const amount = (text: string, of: TokenRef) =>
  lit({ type: "amount", value: parseAmount(text, of) });

function makeWorld(options?: SimulatedWorldOptions): SimulatedWorld {
  const world = new SimulatedWorld(options);
  world.addToken(USDC, "1");
  world.addToken(TEST, "0.5");
  const [main] = world.wallets;
  world.setBalance(main!.address, parseAmount("100", USDC));
  world.setBalance(main!.address, parseAmount("10", TEST));
  return world;
}

const MAIN = lit({ type: "wallet", value: makeWorld().wallets[0]! });
const SAVINGS = lit({ type: "wallet", value: makeWorld().wallets[1]! });

type Def = [
  id: string,
  type: string,
  literals?: GraphInput["nodes"][number]["literals"],
  config?: GraphInput["nodes"][number]["config"],
];

interface Outcome {
  readonly events: RunEvent[];
  readonly result: RunResult;
  readonly world: SimulatedWorld;
  /** Outputs of a node the last time it ran or was evaluated. */
  readonly out: (id: string, pinId: string) => unknown;
  readonly started: string[];
  readonly logs: string[];
}

async function run(nodes: Def[], wires: string[], world = makeWorld()): Promise<Outcome> {
  const hasTrigger = nodes.some(([id]) => id === "s");
  const graph = GraphSchema.parse({
    schemaVersion: 1,
    id: "g",
    name: "g",
    settings: {},
    nodes: [...(hasTrigger ? [] : [["s", "trigger.onRun"] as Def]), ...nodes].map(
      ([id, type, literals = {}, config = {}]) => ({
        id,
        type,
        position: { x: 0, y: 0 },
        literals,
        config,
      }),
    ),
    edges: wires.map((wire, i) => {
      const [from = "", to = ""] = wire.split(">");
      const [fromNode = "", fromPin = "exec"] = from.split(".");
      const [toNode = "", toPin = "exec"] = to.split(".");
      return {
        id: `e${String(i)}`,
        from: { node: fromNode, pin: fromPin },
        to: { node: toNode, pin: toPin },
      };
    }),
  });
  const events: RunEvent[] = [];
  const result = await runGraph({
    runId: "r",
    graph,
    registry: nodeRegistry,
    triggerId: "s",
    mode: "simulation",
    host: world,
    onEvent: (event) => {
      events.push(event);
    },
  });
  return {
    events,
    result,
    world,
    out: (id, pinId) => {
      const event = events.findLast(
        (e): e is Extract<RunEvent, { type: "node:success" | "node:evaluated" }> =>
          (e.type === "node:success" || e.type === "node:evaluated") && e.nodeId === id,
      );
      return event?.outputs[pinId]?.value;
    },
    started: events.flatMap((e) => (e.type === "node:start" ? [e.nodeId] : [])),
    logs: events.flatMap((e) => (e.type === "log" ? [e.message] : [])),
  };
}

/** Runs one action node after the trigger. */
const runOne = (
  type: string,
  literals: Def[2] = {},
  config: Def[3] = {},
  world?: SimulatedWorld,
): Promise<Outcome> => run([["n", type, literals, config]], ["s>n"], world);

/** Evaluates pure nodes by logging the output of the last one. */
const evaluate = (nodes: Def[], wires: string[], output: string): Promise<Outcome> =>
  run([...nodes, ["log", "output.log"]], ["s>log", ...wires, `${output}>log.message`]);

describe("registry", () => {
  it("has well-formed, documented nodes", () => {
    const categories = NODE_CATEGORIES.map((category): string => category.id);
    expect(nodeRegistry.all()).toHaveLength(43);
    for (const node of nodeRegistry.all()) {
      expect(categories, node.type).toContain(node.category);
      expect(node.type).toMatch(/^[a-z]+\.[a-zA-Z]+$/);
      expect(node.description.length, node.type).toBeGreaterThan(5);
      expect(node.example.length, node.type).toBeGreaterThan(3);
    }
  });

  it("has nodes in every category", () => {
    for (const { id } of NODE_CATEGORIES) {
      expect(nodeRegistry.all().some((node) => node.category === id)).toBe(true);
    }
  });

  it("only lets nodes with execution pins change anything", () => {
    for (const node of nodeRegistry.all()) {
      const config = node.config.safeParse({ name: "x", walletId: "w0" });
      const pins = node.pins(config.data);
      if (isPure(pins) || isTrigger(pins)) {
        expect(["none", "read"], node.type).toContain(node.sideEffect);
      }
    }
  });
});

describe("lists", () => {
  /** Reads a list by saving it in a variable, the simplest block that takes any type. */
  const collect = (
    nodes: Def[],
    wires: string[],
    output: string,
    type: string,
    world = makeWorld(),
  ) =>
    run(
      [...nodes, ["v", "output.setVariable", {}, { name: "x", type }]],
      ["s>v", ...wires, `${output}>v.value`],
      world,
    );

  it("lists the chosen wallets in order, or every wallet of a family", async () => {
    const chosen = await collect(
      [["w", "list.wallets", {}, { walletIds: ["w1", "w0"] }]],
      [],
      "w.wallets",
      "list<wallet>",
    );
    expect(chosen.out("w", "wallets")).toEqual([SAVINGS, MAIN]);
    const all = await collect(
      [["w", "list.wallets", {}, { use: "all Solana" }]],
      [],
      "w.wallets",
      "list<wallet>",
      makeWorld({ solanaWallets: ["Sol A", "Sol B"] }),
    );
    expect(all.out("w", "wallets")).toMatchObject([{ label: "Sol A" }, { label: "Sol B" }]);
  });

  it("reads tokens from their addresses, once each", async () => {
    const { out } = await collect(
      [["t", "list.tokens", {}, { addresses: [USDC.address, "native", USDC.address] }]],
      [],
      "t.tokens",
      "list<token>",
    );
    expect(out("t", "tokens")).toEqual([token(USDC), token(ETH)]);
  });

  it("joins values and lists, skipping empty inputs", async () => {
    const { out } = await collect(
      [
        ["w", "list.wallets", {}, { walletIds: ["w2", "w1"] }],
        ["m", "list.make", { item1: MAIN }, { type: "wallet", items: 3 }],
      ],
      ["w.wallets>m.item3"],
      "m.list",
      "list<wallet>",
    );
    expect(out("m", "list")).toMatchObject([{ id: "w0" }, { id: "w2" }, { id: "w1" }]);
  });

  it("asks for what is missing, and refuses to mix families", async () => {
    const empty = await collect([["t", "list.tokens"]], [], "t.tokens", "list<token>");
    expect(empty.result.error?.message).toMatch(/paste at least one token address/);
    const mixed = await collect(
      [["m", "list.make", { item1: USDC.address, item2: SOL_MINT }, { type: "address" }]],
      [],
      "m.list",
      "list<address>",
    );
    expect(mixed.result.status).toBe("failed");
    expect(mixed.result.error?.message).toMatch(/Solana/);
  });
});

describe("For Each", () => {
  const listOfWallets: Def = ["w", "list.wallets", {}, { walletIds: ["w0", "w1", "w2"] }];

  it("goes through a list of any type, then counts", async () => {
    const { logs, out, started } = await run(
      [
        ["m", "list.make", { item1: 5, item2: 7 }, { type: "number" }],
        ["f", "flow.forEach", {}, { type: "number" }],
        ["log", "output.log"],
        ["done", "output.log"],
      ],
      [
        "s>f",
        "m.list>f.list",
        "f.each>log",
        "f.item>log.message",
        "f.completed>done",
        "f.succeeded>done.message",
      ],
    );
    expect(started).toEqual(["s", "f", "log", "log", "done"]);
    expect(logs).toEqual(["5", "7", "2"]);
    expect(out("m", "list")).toEqual([5, 7]);
  });

  it("goes on after a failed payment, one by one or in parallel", async () => {
    for (const mode of ["one by one", "in parallel"]) {
      const world = makeWorld();
      world.setBalance(world.wallets[1]!.address, parseAmount("0", ETH));
      const { result, events } = await run(
        [
          listOfWallets,
          ["f", "flow.forEach", {}, { type: "wallet", run: mode, onFailure: "continue" }],
          ["pay", "action.transfer", { to: SPENDER, amount: amount("0.1", ETH) }],
        ],
        ["s>f", "w.wallets>f.list", "f.each>pay", "f.item>pay.from"],
        world,
      );
      expect(result.status).toBe("succeeded");
      expect(events.findLast((event) => event.type === "loop:item")).toMatchObject({
        succeeded: 2,
        failed: 1,
        total: 3,
      });
      expect(world.balance(SPENDER, ETH)).toEqual(parseAmount("0.2", ETH));
    }
  });

  it("refuses Set Variable inside a parallel loop", async () => {
    const graph = (mode: string) =>
      run(
        [
          listOfWallets,
          ["f", "flow.forEach", {}, { run: mode }],
          ["v", "output.setVariable", { value: 1 }, { name: "x" }],
        ],
        ["s>f", "w.wallets>f.list", "f.each>v"],
      );
    expect((await graph("one by one")).result.status).toBe("succeeded");
    expect((await graph("in parallel")).result.error?.message).toMatch(
      /Set Variable cannot run inside a parallel For Each/,
    );
  });
});

describe("triggers", () => {
  it.each(["trigger.onRun", "trigger.schedule"])("%s starts the chain", async (type) => {
    const { started, result } = await run(
      [
        ["s", type],
        ["log", "output.log", { message: "hi" }],
      ],
      ["s>log"],
    );
    expect(result.status).toBe("succeeded");
    expect(started).toEqual(["s", "log"]);
  });

  it("schedule rejects a bad cron", async () => {
    const { result } = await run([["s", "trigger.schedule", {}, { cron: "99 9 * * 1" }]], []);
    expect(result.error?.message).toMatch(/minute must be between 0 and 59/);
  });

  it("on balance change reports the balance, of a token or the native coin", async () => {
    const native = await run([["s", "trigger.onBalanceChange", { wallet: MAIN }]], []);
    expect(native.out("s", "balance")).toEqual(amount("1", ETH));
    const usdc = await run(
      [["s", "trigger.onBalanceChange", { wallet: MAIN, token: token(USDC) }]],
      [],
    );
    expect(usdc.out("s", "balance")).toEqual(amount("100", USDC));
  });
});

describe("cron", () => {
  it.each(["* * * * *", "0 9 * * 1", "*/15 0-6,12 1 1-12/2 0"])("accepts %s", (cron) => {
    expect(cronError(cron)).toBeUndefined();
  });

  it.each([
    ["* * * *", /five parts/],
    ["x * * * *", /not a valid minute/],
    ["* 24 * * *", /hour must be between/],
    ["* * 0 * *", /day of month/],
    ["* 9-5 * * *", /backwards/],
    ["*/0 * * * *", /step cannot be zero/],
  ])("explains %s", (cron, message) => {
    expect(cronError(cron)).toMatch(message);
  });
});

describe("flow control", () => {
  it("sequence runs every chain in order, with as many outputs as configured", async () => {
    const { logs } = await run(
      [
        ["q", "flow.sequence", {}, { outputs: 3 }],
        ["a", "output.log", { message: "a" }],
        ["b", "output.log", { message: "b" }],
        ["c", "output.log", { message: "c" }],
      ],
      ["s>q", "q.then3>c", "q.then1>a", "q.then2>b"],
    );
    expect(logs).toEqual(["a", "b", "c"]);
  });

  it.each([
    [true, "a"],
    [false, "b"],
  ])("branch on %s", async (condition, expected) => {
    const { logs } = await run(
      [
        ["b", "flow.branch", { condition }],
        ["x", "output.log", { message: "a" }],
        ["y", "output.log", { message: "b" }],
      ],
      ["s>b", "b.then>x", "b.else>y"],
    );
    expect(logs).toEqual([expected]);
  });

  it("repeat counts from 0 and reports the total at the end", async () => {
    const { logs } = await run(
      [
        ["r", "flow.repeat", { count: 3 }],
        ["x", "output.log"],
        ["y", "output.log"],
      ],
      ["s>r", "r.each>x", "r.completed>y", "r.index>x.message", "r.index>y.message"],
    );
    expect(logs).toEqual(["0", "1", "2", "3"]);
  });

  it.each([-1, 1.5, 1001])("repeat rejects %d", async (count) => {
    expect((await runOne("flow.repeat", { count })).result.error?.message).toMatch(/whole number/);
  });

  it("for each wallet visits all wallets, or only the chosen ones", async () => {
    const visit = async (walletIds: string[]): Promise<number> =>
      (
        await run(
          [
            ["f", "flow.forEachWallet", {}, { walletIds }],
            ["b", "wallet.getBalance"],
            ["x", "output.log"],
          ],
          ["s>f", "f.each>x", "f.wallet>b.wallet", "b.balance>x.message"],
        )
      ).logs.length;
    expect(await visit([])).toBe(3);
    expect(await visit(["w1"])).toBe(1);
  });

  it("delay waits on the script clock and has bounds", async () => {
    const world = makeWorld();
    const before = world.clock.now();
    expect((await runOne("flow.delay", { seconds: 30 }, {}, world)).result.status).toBe(
      "succeeded",
    );
    expect(world.clock.now() - before).toBe(30_000);
    expect((await runOne("flow.delay", { seconds: -1 })).result.error?.message).toMatch(/7 days/);
  });

  it("stop ends the run with the configured outcome", async () => {
    expect((await runOne("flow.stop")).result.status).toBe("succeeded");
    const failed = await runOne("flow.stop", { reason: "Unsafe." }, { outcome: "failed" });
    expect(failed.result).toMatchObject({ status: "failed", error: { message: "Unsafe." } });
  });

  it("reroute passes execution and data on", async () => {
    const { logs } = await run(
      [
        ["r", "core.reroute"],
        ["n", "data.number", {}, { value: 4 }],
        ["d", "core.reroute", {}, { type: "number" }],
        ["x", "output.log"],
      ],
      ["s>r.in", "r.out>x", "n.value>d.in", "d.out>x.message"],
    );
    expect(logs).toEqual(["4"]);
  });
});

describe("wallets", () => {
  it("create wallet derives a labeled wallet", async () => {
    const { out, world } = await runOne("wallet.create", { label: "Fresh" });
    expect(out("n", "wallet")).toMatchObject({ id: "w3", label: "Fresh" });
    expect(world.wallets).toHaveLength(4);
  });

  it("remove wallet keeps a wallet that holds something, or the last of its family", async () => {
    const world = makeWorld();
    const removed = await runOne("wallet.remove", { wallet: MAIN }, {}, world);
    expect(removed.out("n", "removed")).toBe(false);
    expect(removed.out("n", "reason")).toBe(
      "Main still holds coins or tokens in this simulation, so it stays.",
    );

    // A world without EVM wallets, and one new, empty wallet: the last of its family stays.
    const lonely = new SimulatedWorld({ wallets: [] });
    const last = await run(
      [
        ["c", "wallet.create", { label: "Only" }],
        ["r", "wallet.remove"],
      ],
      ["s>c", "c>r", "c.wallet>r.wallet"],
      lonely,
    );
    expect(last.out("r", "removed")).toBe(false);
    expect(last.out("r", "reason")).toBe("Only is the last EVM wallet, so it stays.");
  });

  it("remove wallet takes an empty wallet out of the simulation only", async () => {
    const world = makeWorld();
    const outcome = await run(
      [
        ["c", "wallet.create", { label: "Empty" }],
        ["r", "wallet.remove"],
        ["again", "wallet.remove"],
      ],
      ["s>c", "c>r", "r>again", "c.wallet>r.wallet", "c.wallet>again.wallet"],
      world,
    );
    expect(outcome.out("r", "removed")).toBe(true);
    expect(outcome.out("r", "reason")).toBe("Removed Empty in this simulation only.");
    expect(outcome.out("again", "reason")).toBe("Empty was already removed in this simulation.");
    expect(outcome.result.status).toBe("succeeded");
  });

  it("wallet selects by ID and explains a missing one", async () => {
    const select = (walletId: string): Promise<Outcome> =>
      evaluate(
        [
          ["w", "wallet.select", {}, { walletId }],
          ["b", "wallet.getBalance"],
        ],
        ["w.wallet>b.wallet"],
        "b.balance",
      );
    expect((await select("w0")).logs).toEqual(["1 ETH"]);
    expect((await select("nope")).result.error?.message).toMatch(/no wallet with the ID "nope"/);
  });

  it("get balance reads tokens, other networks and plain addresses", async () => {
    const balance = async (literals: Def[2]): Promise<string | undefined> =>
      (await evaluate([["b", "wallet.getBalance", literals]], [], "b.balance")).logs[0];
    expect(await balance({ wallet: MAIN, token: token(USDC) })).toBe("100 USDC");
    expect(await balance({ wallet: MAIN, chain: chainRef("sepolia") })).toBe("1 ETH");
    expect(await balance({ wallet: SPENDER })).toBe("0 ETH");
  });
});

describe("tokens", () => {
  const world = (): SimulatedWorld => makeWorld({ wallets: [], solanaWallets: ["Sol A", "Sol B"] });
  const wallet = (index: number) => lit({ type: "wallet", value: world().wallets[index]! });
  const SOLANA = chainRef("solana-devnet");
  const create = (config: Def[3] = {}): Def => [
    "c",
    "token.create",
    { wallet: wallet(0), name: "Hilo Gold", symbol: "GOLD", supply: 1000, chain: SOLANA },
    config,
  ];
  const mint: Def = ["m", "token.mintTo", { wallet: wallet(0), chain: SOLANA }];
  const revoke = (config: Def[3] = {}): Def => [
    "r",
    "token.revokeAuthority",
    { wallet: wallet(0), chain: SOLANA },
    config,
  ];
  const MINTS = ["s>c", "c.received>m.amount", "c.token>r.token"];

  it("creates a token, mints more of it and revokes the authority", async () => {
    const {
      result,
      out,
      world: after,
    } = await run([create(), mint, revoke()], [...MINTS, "c>m", "m>r"], world());
    expect(result.error).toBeUndefined();
    const token = out("c", "token") as TokenRef;
    expect(token).toMatchObject({ symbol: "GOLD", decimals: 6, program: "token-2022" });
    expect(out("c", "received")).toEqual(amount("1000", token));
    expect(after.balance(after.wallets[0]!.address, token)).toEqual(parseAmount("2000", token));
  });

  it("refuses to mint once the authority is gone", async () => {
    const { result } = await run(
      [create({ revokeMint: true }), mint],
      ["s>c", "c>m", MINTS[1]!],
      world(),
    );
    expect(result.error).toMatchObject({ nodeId: "m", message: /GOLD has no mint authority/ });
  });

  it.each([
    ["pumpfun", "pump.fun", {}],
    ["meteora", "Meteora", { graduateAt: 60 }],
  ])("launches on %s, sells out the curve and graduates", async (provider, launchpad, config) => {
    const sol = nativeToken("solana-devnet");
    const rich = (): SimulatedWorld => {
      const made = world();
      made.setBalance(made.wallets[0]!.address, parseAmount("200", sol));
      return made;
    };
    const coin: Def = [
      "c",
      "token.create",
      {
        wallet: wallet(0),
        name: "Curve",
        symbol: "CRV",
        firstBuy: amount("40", sol),
        chain: SOLANA,
      },
      { provider, ...config },
    ];
    const buy = (id: string): Def => [
      id,
      "action.buyToken",
      { wallet: wallet(0), amount: amount("50", sol), chain: SOLANA },
    ];
    const graduate: Def = ["g", "token.graduate", { wallet: wallet(0), chain: SOLANA }];
    const { result, out } = await run(
      [coin, buy("b"), graduate, ["st", "token.status"], ["log", "output.log"]],
      [
        "s>c",
        "c>b",
        "b>g",
        "g>log",
        "c.token>b.token",
        "c.token>g.token",
        "c.token>st.token",
        "st.launchpad>log.message",
      ],
      rich(),
    );
    expect(result.error).toBeUndefined();
    expect(out("st", "graduated")).toBe(true);
    expect(out("st", "launchpad")).toBe(launchpad);
    expect(out("st", "progress")).toBe(100);

    const early = await run([coin, graduate], ["s>c", "c>g", "c.token>g.token"], rich());
    expect(early.result.error?.message).toMatch(/cannot graduate yet/);
  });

  it("asks for something to revoke", () => {
    const problems = nodeRegistry.get("token.revokeAuthority")?.configProblems;
    expect(problems?.({ mint: false, freeze: false, metadata: false })).toHaveLength(1);
    expect(problems?.({})).toEqual([]);
  });

  it("needs a Solana network", async () => {
    const evm: Def = ["c", "token.create", { wallet: MAIN, name: "A", symbol: "A" }];
    expect((await run([evm], ["s>c"])).result.error?.message).toMatch(/Solana/);
  });
});

describe("Token Holdings and Sell Batch", () => {
  const sol = nativeToken("solana-devnet");
  const coin = (symbol: string, address: string): TokenRef => ({
    family: "solana",
    chain: "solana-devnet",
    address: address as Extract<TokenRef, { family: "solana" }>["address"],
    symbol,
    decimals: 6,
    program: "token",
  });
  const GOOD = coin("GOOD", SOL_MINT);
  const BAD = coin("BAD", "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc");
  const network = lit({ type: "chain", value: chainRef("solana-devnet") });
  const setUp = () => {
    const made = new SimulatedWorld({ solanaWallets: ["Sol"] });
    const owner = made.wallets.find(({ family }) => family === "solana")!;
    made.addToken(GOOD, "15");
    made.addToken(BAD, "1");
    made.setBalance(owner.address, parseAmount("10", GOOD));
    made.setBalance(owner.address, parseAmount("10", BAD));
    made.setSafety(BAD, { sellable: false });
    return { made, owner, wallet: lit({ type: "wallet", value: owner }) };
  };

  it("lists what a wallet holds, with filters", async () => {
    const { made, wallet } = setUp();
    const list = (literals: Def[2], config: Def[3] = {}) =>
      run(
        [
          ["h", "list.holdings", { wallet, chain: network, ...literals }, config],
          ["log", "output.log"],
        ],
        ["s>log", "h.count>log.message"],
        made,
      );
    const symbols = ({ out }: Outcome) =>
      (out("h", "tokens") as TokenRef[]).map(({ symbol }) => symbol);
    const tokens = (...all: TokenRef[]) => lit({ type: "list<token>", value: all });
    expect(symbols(await list({}))).toEqual(["SAMPLE1", "SAMPLE2", "GOOD", "BAD"]);
    expect(symbols(await list({ only: tokens(GOOD, BAD), except: tokens(BAD) }))).toEqual(["GOOD"]);
    // 10 GOOD at 15 USD is 1 SOL at 150 USD.
    const worth = await list({}, { minValue: 0.5 });
    expect(symbols(worth)).toEqual(["GOOD"]);
    expect(worth.out("h", "amounts")).toMatchObject([{ raw: "10000000" }]);
    const { result } = await run(
      [
        ["h", "list.holdings", { wallet: MAIN }],
        ["log", "output.log"],
      ],
      ["s>log", "h.count>log.message"],
    );
    expect(result.error?.message).toMatch(/Use a Token List/);
  });

  it("sells every holding, and one that cannot be sold does not stop the rest", async () => {
    const { made, owner, wallet } = setUp();
    const { result, out, logs } = await run(
      [
        ["h", "list.holdings", { wallet, chain: network }],
        ["b", "action.sellBatch", { wallet, chain: network }, { percent: 50 }],
        ["log", "output.log"],
      ],
      ["s>b", "b>log", "h.tokens>b.tokens", "b.failed>log.message"],
      made,
    );
    expect(result.status).toBe("succeeded");
    expect(out("b", "sold")).toBe(3);
    expect(out("b", "failedTokens")).toEqual([BAD]);
    expect(made.balance(owner.address, GOOD)).toEqual(parseAmount("5", GOOD));
    expect(made.balance(owner.address, BAD)).toEqual(parseAmount("10", BAD));
    expect(out("b", "received")).toMatchObject({ token: sol });
    expect(logs).toContainEqual(expect.stringMatching(/^BAD: not sold\. .*cannot be sold/));
    expect(logs).toContainEqual(expect.stringMatching(/^Sold 3 of 4 for 0\.\d+ SOL\. 1 failed\.$/));
  });

  it("sells exact amounts, and can stop at the first failure", async () => {
    const { made, owner, wallet } = setUp();
    const amounts = lit({
      type: "list<amount>",
      value: [parseAmount("1", BAD), parseAmount("2", GOOD)],
    });
    const literals = { wallet, chain: network, amounts };
    const batch = (config: Def[3]) =>
      run([["b", "action.sellBatch", literals, { sell: "amounts", ...config }]], ["s>b"], made);
    const stopped = await batch({ onFailure: "stop" });
    expect(stopped.result.error?.message).toMatch(/^Sold 0 of 2 .*then stopped\. BAD: /);
    expect(made.balance(owner.address, GOOD)).toEqual(parseAmount("10", GOOD));
  });

  it("works on EVM networks too, from a list of tokens", async () => {
    const { out, world } = await run(
      [
        ["t", "list.tokens", {}, { addresses: [USDC.address, TEST.address] }],
        ["b", "action.sellBatch", { wallet: MAIN }],
      ],
      ["s>b", "t.tokens>b.tokens"],
    );
    expect(out("b", "sold")).toBe(2);
    expect(world.balance(world.wallets[0]!.address, USDC).raw).toBe(0n);
  });
});

describe("Bundle", () => {
  const sol = nativeToken("solana-devnet");
  const network = lit({ type: "chain", value: chainRef("solana-devnet") });
  const setUp = () => {
    const made = new SimulatedWorld({ solanaWallets: ["A", "B"] });
    const [a, b] = made.wallets.filter(({ family }) => family === "solana");
    const pay = (id: string, from: typeof a, text: string): Def => [
      id,
      "action.transfer",
      {
        from: lit({ type: "wallet", value: from! }),
        to: lit({ type: "wallet", value: b! }),
        amount: amount(text, sol),
        chain: network,
      },
    ];
    const bundle: Def = ["b", "action.bundle", { chain: network }, { tip: 0.01 }];
    return { made, a: a!, b: b!, pay, bundle };
  };
  const wires = ["s>b", "b.transactions>one", "one>two", "b.completed>ok", "b.failed>no"];
  const ends: Def[] = [
    ["ok", "output.log", { message: "landed" }],
    ["no", "output.log", { message: "failed" }],
  ];

  it("sends its body at once, then goes on with the real results", async () => {
    const { made, a, pay, bundle } = setUp();
    const { result, out, started, logs, events } = await run(
      [bundle, pay("one", a, "0.1"), pay("two", a, "0.2"), ...ends],
      wires,
      made,
    );
    expect(result.error?.message).toBeUndefined();
    // The collecting pass is silent: each block is reported once, after the bundle.
    expect(started).toEqual(["s", "b", "one", "two", "ok"]);
    expect(logs).toEqual(["The bundle landed: 2 transactions.", "landed"]);
    expect(out("b", "count")).toBe(2);
    expect(out("one", "txHash")).toMatchObject({ family: "solana" });
    expect(events.filter(({ type }) => type === "tx:confirmed")).toHaveLength(2);
    // Two transfers, the tip and two fees: each transfer was made once.
    expect(made.balance(a.address, sol).raw).toBeLessThan(690_000_000n);
    expect(made.balance(a.address, sol).raw).toBeGreaterThan(685_000_000n);
  });

  it("takes every item of a loop into the same bundle", async () => {
    const { made, a, pay, bundle } = setUp();
    const { result, out, started, logs, events } = await run(
      [bundle, ["r", "flow.repeat", { count: 3 }], pay("one", a, "0.1"), ...ends],
      ["s>b", "b.transactions>r", "r.each>one", "b.completed>ok"],
      made,
    );
    expect(result.error?.message).toBeUndefined();
    expect(out("b", "count")).toBe(3);
    expect(started).toEqual(["s", "b", "r", "one", "one", "one", "ok"]);
    expect(logs).toEqual(["The bundle landed: 3 transactions.", "landed"]);
    expect(events.filter(({ type }) => type === "tx:confirmed")).toHaveLength(3);
    expect(made.balance(a.address, sol).raw).toBeGreaterThan(685_000_000n);
  });

  it("does nothing at all when one part cannot work", async () => {
    const { made, a, b, pay, bundle } = setUp();
    const { result } = await run(
      [bundle, pay("one", a, "0.1"), pay("two", a, "5"), ...ends],
      wires,
      made,
    );
    expect(result.error?.message).toMatch(/holds .* but 5 SOL is needed/);
    expect(made.balance(a.address, sol)).toEqual(parseAmount("1", sol));
    expect(made.balance(b.address, sol)).toEqual(parseAmount("1", sol));
  });

  it("refuses to be empty, too long, or to hold what cannot be undone", async () => {
    const { a, pay, bundle } = setUp();
    const empty = await run([bundle], ["s>b"], setUp().made);
    expect(empty.result.error?.message).toMatch(/is empty/);
    const many = await run(
      [bundle, ["r", "flow.repeat", { count: 6 }], pay("one", a, "0.01")],
      ["s>b", "b.transactions>r", "r.each>one"],
      setUp().made,
    );
    expect(many.result.error?.message).toMatch(/at most 5 transactions, and this one has 6/);
    const message = await run(
      [bundle, pay("one", a, "0.1"), ["n", "output.notify", { message: "x" }]],
      ["s>b", "b.transactions>one", "one>n"],
      setUp().made,
    );
    expect(message.result.error?.message).toMatch(/cannot run inside Bundle/);
    const result = await run(
      [bundle, pay("one", a, "0.1"), ["log", "output.log"]],
      ["s>b", "b.transactions>one", "one>log", "one.txHash>log.message"],
      setUp().made,
    );
    expect(result.result.error?.message).toMatch(/Use the result after Completed/);
  });

  it("lets the blocks after Completed use the results, but not the ones after Failed", async () => {
    const { made, a, pay, bundle } = setUp();
    const nodes: Def[] = [bundle, pay("one", a, "0.1"), ["log", "output.log"]];
    const after = (pinId: string) =>
      run(nodes, ["s>b", "b.transactions>one", `b.${pinId}>log`, "one.txHash>log.message"], made);
    const about = async (pinId: string) =>
      (await after(pinId)).result.issues.filter(({ nodeId }) => nodeId === "log");
    expect(await about("completed")).toEqual([]);
    expect(await about("failed")).toHaveLength(1);
  });
});

describe("actions", () => {
  it("transfer sends to a wallet or an address", async () => {
    const toWallet = await runOne("action.transfer", {
      from: MAIN,
      to: SAVINGS,
      amount: amount("0.25", ETH),
    });
    expect(toWallet.out("n", "txHash")).toMatchObject({ chainId: 84532 });
    expect(toWallet.world.balance(toWallet.world.wallets[1]!.address, ETH)).toEqual(
      parseAmount("1.25", ETH),
    );
    const toAddress = await runOne("action.transfer", {
      from: MAIN,
      to: SPENDER,
      amount: amount("5", USDC),
    });
    expect(toAddress.world.balance(SPENDER, USDC)).toEqual(parseAmount("5", USDC));
  });

  it.each([
    ["action.transfer", { from: MAIN, to: SAVINGS, amount: amount("0", ETH) }],
    ["action.buyToken", { wallet: MAIN, token: token(TEST), amount: amount("0", USDC) }],
    ["action.sellToken", { wallet: MAIN, amount: amount("0", TEST) }],
  ])("%s rejects a zero amount", async (type, literals) => {
    const { result, world } = await runOne(type, literals);
    expect(result.error?.message).toMatch(/greater than zero/);
    expect(world.txCount).toBe(0);
  });

  it("reports missing funds and a wrong network", async () => {
    const poor = await runOne("action.transfer", {
      from: MAIN,
      to: SAVINGS,
      amount: amount("999", USDC),
    });
    expect(poor.result.error?.code).toBe("insufficient-funds");
    const wrong = await runOne("action.transfer", {
      from: MAIN,
      to: SAVINGS,
      amount: amount("1", USDC),
      chain: chainRef("sepolia"),
    });
    expect(wrong.result.error?.message).toMatch(/network/);
  });

  it("buy token spends the exact amount", async () => {
    const { out, world } = await runOne("action.buyToken", {
      wallet: MAIN,
      token: token(TEST),
      amount: amount("5", USDC),
    });
    expect(out("n", "received")).toEqual(amount("9.97", TEST));
    expect(world.balance(world.wallets[0]!.address, USDC)).toEqual(parseAmount("95", USDC));
  });

  it("sell token receives the chosen token, or the native coin", async () => {
    const usdc = await runOne("action.sellToken", {
      wallet: MAIN,
      amount: amount("10", TEST),
      receive: token(USDC),
    });
    expect(usdc.out("n", "received")).toEqual(amount("4.985", USDC));
    const native = await runOne("action.sellToken", { wallet: MAIN, amount: amount("10", TEST) });
    expect(native.out("n", "received")).toEqual(amount("0.0024925", ETH));
  });

  it("approve sets an exact allowance, revokes with zero and rejects the native coin", async () => {
    const approve = (text: string, of: TokenRef, world?: SimulatedWorld): Promise<Outcome> =>
      runOne(
        "action.approveToken",
        { owner: MAIN, spender: SPENDER, amount: amount(text, of) },
        {},
        world,
      );
    const { world } = await approve("7", USDC);
    const owner = world.wallets[0]!.address;
    expect(world.allowance(owner, SPENDER, USDC)).toEqual(parseAmount("7", USDC));
    const revoked = await approve("0", USDC);
    expect(revoked.world.allowance(owner, SPENDER, USDC).raw).toBe(0n);
    expect((await approve("1", ETH)).result.error?.message).toMatch(/needs no approval/);
  });
});

describe("safety", () => {
  const HONEYPOT: Partial<SafetyReport> = {
    sellable: false,
    riskScore: 100,
    blocking: [
      "selling it fails (the token refused the transfer), so money put in cannot come back out",
    ],
  };
  // What the check finds for USDC on a Base fork.
  const USDC_LIKE: Partial<SafetyReport> = {
    riskScore: 50,
    adminControls: [
      "it is an upgradeable proxy: its code can be replaced at any time",
      "it has an owner (0x3ABd6f64A422225E61E435baE41db12096106df7) who has not given up control",
      "its owner may be able to mint new tokens, pause transfers, block holders from selling",
    ],
  };

  it.each<[string, Partial<SafetyReport>, Def[3], string, boolean, RegExp | ""]>([
    ["a clean token", {}, {}, "yes", false, ""],
    [
      "a small tax within the limit",
      { buyTaxPct: 2, sellTaxPct: 2 },
      {},
      "yes",
      false,
      /within your limit of 10 %/,
    ],
    ["a honeypot", HONEYPOT, {}, "no", true, ""],
    ["not sellable, with no reason given", { sellable: false }, {}, "no", true, ""],
    ["a buy tax above the limit", { buyTaxPct: 11 }, {}, "no", true, ""],
    ["a sell tax above the limit", { sellTaxPct: 50 }, {}, "no", true, ""],
    [
      "a near-empty pool",
      { blocking: ["its pool holds almost nothing (0.010 ETH), so any trade moves the price"] },
      {},
      "no",
      true,
      "",
    ],
    [
      "a thin pool",
      { warnings: ["its pool is thin (0.50 ETH), so prices move a lot"] },
      {},
      "yes",
      false,
      /pool is thin/,
    ],
    [
      "a stablecoin's admin controls",
      USDC_LIKE,
      {},
      "yes",
      false,
      /upgradeable proxy.*\n.*owner.*\n.*pause transfers, block holders from selling$/,
    ],
    [
      "admin controls treated as blocking",
      USDC_LIKE,
      { treatAdminControlsAsBlocking: true },
      "no",
      true,
      "",
    ],
  ])(
    "%s goes through the right exit",
    async (_name, report, config, expected, blocking, warnings) => {
      const world = makeWorld();
      world.setSafety(TEST, report);
      const { events, out, logs } = await runOne(
        "safety.checkToken",
        { token: token(TEST) },
        config,
        world,
      );
      const success = events.find((e) => e.type === "node:success" && e.nodeId === "n");
      expect(success).toMatchObject({ next: [expected] });
      expect(out("n", "blocking")).toBe(blocking);
      if (warnings === "") {
        expect(out("n", "warnings")).toBe("");
      } else {
        expect(out("n", "warnings")).toMatch(warnings);
      }
      expect(out("n", "buyTaxPct")).toBe(report.buyTaxPct ?? 0);
      expect(logs[0]).toMatch(expected === "yes" ? /TEST passed/ : /TEST failed/);
    },
  );

  it("explains admin controls, and says how to make them block", async () => {
    const world = makeWorld();
    world.setSafety(TEST, USDC_LIKE);
    const { logs } = await runOne("safety.checkToken", { token: token(TEST) }, {}, world);
    expect(logs[1]).toMatch(/^TEST warnings: it is an upgradeable proxy/);
    expect(logs[1]).toMatch(/common for regulated stablecoins such as USDC and USDT/);
    expect(logs[1]).toMatch(/Treat admin controls as blocking/);
  });

  it("names every blocking reason when admin controls block", async () => {
    const world = makeWorld();
    world.setSafety(TEST, { ...USDC_LIKE, sellTaxPct: 20 });
    const { logs } = await runOne(
      "safety.checkToken",
      { token: token(TEST) },
      { treatAdminControlsAsBlocking: true },
      world,
    );
    expect(logs[0]).toMatch(
      /sell tax is 20 %, above your limit of 10 %; it is an upgradeable proxy/,
    );
    expect(logs).toHaveLength(1);
  });

  it.each([
    [true, "approved"],
    [false, "rejected"],
  ])("confirmation answered %s", async (answer, expected) => {
    const { events } = await runOne(
      "safety.requireConfirmation",
      { message: "Sell all?" },
      {},
      makeWorld({ confirm: () => answer }),
    );
    expect(events.find((e) => e.type === "confirm:requested")).toMatchObject({
      title: "Sell all?",
    });
    expect(events.find((e) => e.type === "node:success" && e.nodeId === "n")).toMatchObject({
      next: [expected],
    });
  });
});

describe("data", () => {
  it("amount uses the typed value, or a wired one", async () => {
    const typed = await evaluate(
      [["a", "data.amount", { token: token(USDC) }, { value: "5" }]],
      [],
      "a.amount",
    );
    expect(typed.logs).toEqual(["5 USDC"]);
    const wired = await evaluate(
      [
        ["n", "data.number", {}, { value: 0.1 }],
        ["a", "data.amount", { token: token(USDC) }, { value: "5" }],
      ],
      ["n.value>a.value"],
      "a.amount",
    );
    expect(wired.logs).toEqual(["0.1 USDC"]);
  });

  it("token reads symbol and decimals on the wired network", async () => {
    const { out } = await run(
      [
        ["c", "data.chain", {}, { chain: "base-sepolia" }],
        ["t", "data.token", {}, { address: USDC.address }],
        ["k", "safety.checkToken"],
      ],
      ["s>k", "c.chain>t.chain", "t.token>k.token"],
    );
    expect(out("t", "token")).toEqual(token(USDC));
    expect(out("c", "chain")).toEqual({ family: "evm", chainId: 84532, key: "base-sepolia" });
  });

  it.each([
    ["add", 7],
    ["subtract", 3],
    ["multiply", 10],
    ["divide", 2.5],
    ["min", 2],
    ["max", 5],
  ])("math %s on numbers", async (operation, expected) => {
    const { out } = await evaluate(
      [["m", "data.math", { a: 5, b: 2 }, { operation }]],
      [],
      "m.result",
    );
    expect(out("m", "result")).toBe(expected);
  });

  it.each([
    ["add", amount("2", USDC), "7 USDC"],
    ["subtract", amount("2", USDC), "3 USDC"],
    ["multiply", 0.3, "1.5 USDC"],
    ["divide", 3, "1.666666 USDC"],
    ["min", amount("2", USDC), "2 USDC"],
    ["max", amount("2", USDC), "5 USDC"],
  ])("math %s on amounts", async (operation, b, expected) => {
    const { logs } = await evaluate(
      [["m", "data.math", { a: amount("5", USDC), b }, { valueType: "amount", operation }]],
      [],
      "m.result",
    );
    expect(logs).toEqual([expected]);
  });

  it("math refuses to divide by zero or mix tokens", async () => {
    const zero = await evaluate(
      [["m", "data.math", { a: 1, b: 0 }, { operation: "divide" }]],
      [],
      "m.result",
    );
    expect(zero.result.error).toMatchObject({ nodeId: "m", message: /by zero/ });
    const mixed = await evaluate(
      [
        [
          "m",
          "data.math",
          { a: amount("1", USDC), b: amount("1", ETH) },
          { valueType: "amount", operation: "add" },
        ],
      ],
      [],
      "m.result",
    );
    expect(mixed.result.error?.message).toMatch(/same token/);
  });

  it.each([
    ["=", false],
    ["≠", true],
    ["<", true],
    ["≤", true],
    [">", false],
    ["≥", false],
  ])("compare 1 %s 2", async (operator, expected) => {
    const numbers = await evaluate(
      [["c", "data.compare", { a: 1, b: 2 }, { operator }]],
      [],
      "c.result",
    );
    expect(numbers.out("c", "result")).toBe(expected);
    const amounts = await evaluate(
      [
        [
          "c",
          "data.compare",
          { a: amount("1", USDC), b: amount("2", USDC) },
          { valueType: "amount", operator },
        ],
      ],
      [],
      "c.result",
    );
    expect(amounts.out("c", "result")).toBe(expected);
  });

  it("token price quotes in a token or the native coin", async () => {
    const price = async (literals: Def[2]): Promise<readonly string[]> =>
      (await evaluate([["p", "data.tokenPrice", literals]], [], "p.price")).logs;
    // The block says where the price came from; the Log block prints Price.
    expect(await price({ token: token(TEST), quote: token(USDC) })).toEqual([
      "TEST: 0.5 USDC (simulation)",
      "0.5 USDC",
    ]);
    expect((await price({ token: token(TEST) })).at(-1)).toBe("0.00025 ETH");
    const source = await evaluate(
      [["p", "data.tokenPrice", { token: token(TEST) }]],
      [],
      "p.source",
    );
    expect(source.logs.at(-1)).toBe("simulation");
  });
});

describe("output", () => {
  it("log uses its level", async () => {
    const { events } = await runOne("output.log", { message: "careful" }, { level: "warn" });
    expect(events.find((e) => e.type === "log")).toMatchObject({
      level: "warn",
      message: "careful",
    });
  });

  it("notify only logs in simulation", async () => {
    const { logs, world } = await runOne("output.notify", { message: "done" });
    expect(world.notifications).toEqual(["done"]);
    expect(logs).toEqual(["Notification: done"]);
  });

  it("variables keep exact amounts between blocks", async () => {
    const config = { name: "spent", type: "amount" };
    const { logs } = await run(
      [
        ["v", "output.setVariable", { value: amount("5", USDC) }, config],
        ["g", "output.getVariable", {}, config],
        ["x", "output.log"],
      ],
      ["s>v", "v>x", "g.value>x.message"],
    );
    expect(logs).toEqual(["5 USDC"]);
  });

  it("explains an unset variable or one of another type", async () => {
    const get: Def = ["g", "output.getVariable", {}, { name: "n", type: "number" }];
    const unset = await evaluate([get], [], "g.value");
    expect(unset.result.error?.message).toMatch(/no value yet/);
    const other = await run(
      [
        ["v", "output.setVariable", { value: "x" }, { name: "n", type: "string" }],
        get,
        ["x", "output.log"],
      ],
      ["s>v", "v>x", "g.value>x.message"],
    );
    expect(other.result.error?.message).toMatch(/holds a string, not a number/);
  });
});
