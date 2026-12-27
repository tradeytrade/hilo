import {
  InMemoryJournal,
  SimulatedWorld,
  runGraph,
  type RunResult,
  type SafetyReport,
} from "@hilo/engine";
import {
  NETWORKS,
  STABLECOINS,
  requireNetwork,
  formatAmount,
  nativeToken,
  parseGraph,
  validateGraph,
  type Graph,
  type NetworkKey,
} from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { nodeRegistry } from "../registry";
import { TEMPLATES, type Template } from "./templates";

const ETH = nativeToken("anvil-base-fork");
const USDC_ON_BASE = STABLECOINS["anvil-base-fork"] ?? ETH;
const BASE_USDC = STABLECOINS["anvil-base-fork"]?.address ?? "native";

function setUp(template: Template, network?: NetworkKey): { world: SimulatedWorld; graph: Graph } {
  const world = new SimulatedWorld({ solanaWallets: ["Main (Solana)"] });
  const [main, savings = main] = world.wallets.filter(
    (wallet) => (wallet.family ?? "evm") === template.family,
  );
  if (main === undefined || savings === undefined) {
    throw new Error("The world has no wallets.");
  }
  return { world, graph: template.build({ main, savings }, `scr_${template.id}`, network) };
}

function trigger(graph: Graph): string {
  const node = graph.nodes.find((candidate) => candidate.type.startsWith("trigger."));
  return node?.id ?? "";
}

function run(world: SimulatedWorld, graph: Graph): Promise<RunResult> {
  return runGraph({
    runId: "template",
    graph,
    registry: nodeRegistry,
    triggerId: trigger(graph),
    mode: "simulation",
    host: world,
    journal: new InMemoryJournal(),
  });
}

/** The graph with an address pasted into its Token block, as a person would. */
function withToken(graph: Graph, address: string): Graph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.type === "data.token" ? { ...node, config: { ...node.config, address } } : node,
    ),
  };
}

function byId(id: string): Template {
  const template = TEMPLATES.find((candidate) => candidate.id === id);
  if (template === undefined) {
    throw new Error(`No template ${id}.`);
  }
  return template;
}

describe("templates", () => {
  it.each(TEMPLATES.map((template) => [template.name, template] as const))(
    "%s is valid once its token is set, has no warnings, and survives a JSON round trip",
    (_, template) => {
      const built = setUp(template).graph;
      const graph = template.id === "safe-buy" ? withToken(built, BASE_USDC) : built;
      expect(validateGraph(graph, nodeRegistry)).toEqual([]);
      expect(parseGraph(JSON.parse(JSON.stringify(graph)))).toEqual({ ok: true, graph });
      expect(graph.name).toBe(template.name);
      expect(graph.settings.chainDefault).toBe(
        template.family === "evm" ? "anvil-base-fork" : "solana-fork",
      );
    },
  );

  it.each(
    NETWORKS.filter(({ family }) => family === "evm").flatMap(({ key }) =>
      TEMPLATES.filter(({ family }) => family === "evm").map((each) => [each.name, key] as const),
    ),
  )("%s works on %s, with its coin", async (name, network) => {
    const template = TEMPLATES.find((each) => each.name === name) ?? byId("");
    const built = setUp(template, network);
    const graph =
      template.id === "safe-buy" ? withToken(built.graph, `0x${"12".repeat(20)}`) : built.graph;
    expect(validateGraph(graph, nodeRegistry)).toEqual([]);
    const { fork, testnet } = requireNetwork(network);
    expect(graph.settings.chainDefault).toBe(fork ?? testnet);
    const { symbol } = nativeToken(fork ?? testnet ?? "");
    // Cleaning up wallets moves no coin, so it names none.
    if (template.id !== "clean-up-wallets") {
      expect(template.describe(network)).toContain(symbol);
    }
    expect((await run(built.world, graph)).status).toBe("succeeded");
    expect(built.world.notifications).toHaveLength(1);
  });

  it("Clean up empty wallets checks every wallet and keeps the ones that hold something", async () => {
    const { world, graph } = setUp(byId("clean-up-wallets"));
    const before = world.wallets.length;
    const outcome = await run(world, graph);
    expect(outcome.status).toBe("succeeded");
    // Every simulated wallet starts with coins: none goes.
    expect(world.wallets).toHaveLength(before);
    expect(world.notifications).toEqual(["Clean-up finished."]);
  });

  it("scales amounts to the coin, and names the network's stablecoin", () => {
    expect(byId("weekly-dca").describe("polygon")).toBe(
      "Every Monday at 09:00, buy USDC with 1 POL from Main.",
    );
    expect(byId("weekly-dca").describe("bnb")).toBe(
      "Every Monday at 09:00, buy USDT with 0.001 BNB from Main.",
    );
  });

  it.each(["weekly-dca", "weekly-dca-solana"])("%s buys and says so", async (id) => {
    const { world, graph } = setUp(byId(id));
    expect((await run(world, graph)).status).toBe("succeeded");
    expect(world.notifications).toEqual(["Weekly DCA: bought USDC."]);
  });

  it("Split Income sends 30 % to Savings above the minimum, and nothing below it", async () => {
    const { world, graph } = setUp(byId("split-income"));
    const [main, savings] = world.wallets;
    expect((await run(world, graph)).status).toBe("succeeded");
    // Main had 1 ETH: 0.3 moved.
    expect(formatAmount(world.balance(savings?.address ?? "0x", ETH))).toBe("1.3 ETH");

    world.setBalance(main?.address ?? "0x", {
      ...world.balance(main?.address ?? "0x", ETH),
      raw: 10n ** 16n,
    });
    expect((await run(world, graph)).status).toBe("succeeded");
    expect(formatAmount(world.balance(savings?.address ?? "0x", ETH))).toBe("1.3 ETH");
    expect(world.notifications).toHaveLength(1);
  });

  it("Sweep to Savings keeps the gas reserve", async () => {
    const { world, graph } = setUp(byId("sweep-to-savings"));
    const [main, savings] = world.wallets;
    expect((await run(world, graph)).status).toBe("succeeded");
    expect(formatAmount(world.balance(savings?.address ?? "0x", ETH))).toBe("1.99 ETH");
    const left = world.balance(main?.address ?? "0x", ETH).raw;
    expect(left).toBeLessThanOrEqual(10n ** 16n);
    expect(left).toBeGreaterThan(0n);
  });

  it("Create and Launch makes the token, then gives up its authorities", async () => {
    const { world, graph } = setUp(byId("create-and-launch"));
    expect((await run(world, graph)).status).toBe("succeeded");
    expect(world.txCount).toBe(2);
    expect(world.notifications).toEqual([
      "Create and Launch: your token is ready, and its supply is final.",
    ]);
  });

  it("Sell All Holdings sells everything it finds, and reports it", async () => {
    const { world, graph } = setUp(byId("sell-all-holdings"));
    expect((await run(world, graph)).status).toBe("succeeded");
    expect(world.notifications).toEqual([
      expect.stringMatching(/^Sold 2 of 2 for .* SOL\. 0 failed\.$/),
    ]);
    // A second time there is nothing left, which is not an error.
    expect(
      (
        await runGraph({
          runId: "again",
          graph,
          registry: nodeRegistry,
          triggerId: trigger(graph),
          mode: "simulation",
          host: world,
          journal: new InMemoryJournal(),
        })
      ).status,
    ).toBe("succeeded");
    expect(world.notifications.at(-1)).toBe("Nothing to sell. 0 failed.");
  });

  it("Safe Buy with Check starts with no token, and asks for one", async () => {
    const { world, graph } = setUp(byId("safe-buy"));
    expect(validateGraph(graph, nodeRegistry)).toEqual([
      {
        severity: "error",
        code: "missing-input",
        nodeId: "token",
        message:
          "Token › Address is required: paste the token's address (contract on EVM, mint on Solana), or choose the native coin.",
      },
    ]);
    expect((await run(world, graph)).status).toBe("failed");
    expect(world.txCount).toBe(0);
  });

  it.each<[string, Partial<SafetyReport>, string]>([
    ["a clean token", {}, "Safe Buy: bought."],
    [
      "a token with admin controls (USDC)",
      {
        riskScore: 50,
        adminControls: ["it is an upgradeable proxy: its code can be replaced at any time"],
      },
      "Safe Buy: bought.",
    ],
    [
      "a taxed token",
      { sellTaxPct: 99 },
      "Safe Buy: the token failed the safety check, nothing was bought.",
    ],
    [
      "a honeypot",
      { sellable: false, blocking: ["selling it fails (the sale reverted)"] },
      "Safe Buy: the token failed the safety check, nothing was bought.",
    ],
  ])("Safe Buy with Check, given %s", async (_name, report, said) => {
    const { world, graph } = setUp(byId("safe-buy"));
    world.setSafety(USDC_ON_BASE, report);
    expect((await run(world, withToken(graph, BASE_USDC))).status).toBe("succeeded");
    expect(world.notifications).toEqual([said]);
    expect(world.txCount).toBe(said === "Safe Buy: bought." ? 1 : 0);
  });
});
