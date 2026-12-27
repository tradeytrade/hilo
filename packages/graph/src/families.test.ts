import { describe, expect, it } from "vitest";
import { z } from "zod";
import { chainRef } from "./chains";
import { GraphSchema, type Graph, type GraphInput } from "./graph-schema";
import type { NodeCatalog, NodePins, NodeSpec } from "./node-spec";
import { pin } from "./pins";
import { validateGraph } from "./validate-graph";

const EVM_WALLET = {
  id: "w1",
  address: "0x1111111111111111111111111111111111111111",
  label: "Main",
};
const SOL_WALLET = {
  family: "solana",
  id: "w2",
  address: "5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N",
  label: "Main (Solana)",
};
const SOL_ADDRESS = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv";
const EVM_ADDRESS = "0x2222222222222222222222222222222222222222";

function spec(
  type: string,
  title: string,
  pins: NodePins,
  extra: Partial<NodeSpec> = {},
): NodeSpec {
  return {
    type,
    title,
    category: "test",
    description: "",
    example: "",
    sideEffect: "none",
    flow: { kind: "one" },
    config: z.object({ chain: z.string().optional() }),
    pins: () => pins,
    ...extra,
  };
}

const exec = pin.exec();
const SPECS = [
  spec("start", "On Run", { inputs: {}, outputs: { exec } }),
  spec("transfer", "Transfer", {
    inputs: {
      exec,
      from: pin.wallet({ label: "From" }),
      to: pin.address({ label: "To", accepts: ["wallet"] }),
      chain: pin.chain({ label: "Network", optional: true }),
      note: pin.string({ optional: true }),
    },
    outputs: { exec, tx: pin.txHash() },
  }),
  spec("balance", "Get Balance", {
    inputs: {
      wallet: pin.wallet({ label: "Wallet" }),
      chain: pin.chain({ label: "Network", optional: true }),
    },
    outputs: { balance: pin.amount(), count: pin.number() },
  }),
  spec("number", "Number", {
    inputs: { n: pin.number({ optional: true }) },
    outputs: { n: pin.number() },
  }),
  spec(
    "chain",
    "Chain",
    { inputs: {}, outputs: { chain: pin.chain({ label: "Network" }) } },
    {
      configFamily: (config) => {
        const key = (config as { chain?: string }).chain;
        return key === undefined
          ? undefined
          : { family: key.startsWith("solana") ? "solana" : "evm", setting: "Network" };
      },
    },
  ),
];
const catalog: NodeCatalog = { get: (type) => SPECS.find((s) => s.type === type) };

type NodeDef = [id: string, type: string, extra?: Partial<GraphInput["nodes"][number]>];

function graph(nodes: NodeDef[], wires: string[] = [], chainDefault = "base-sepolia"): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "g",
    name: "g",
    settings: { chainDefault },
    nodes: [["start", "start"] as NodeDef, ...nodes].map(([id, type, more]) => ({
      id,
      type,
      position: { x: 0, y: 0 },
      ...more,
    })),
    edges: wires.map((wire, i) => {
      const [from = "", to = ""] = wire.split(">");
      const [fromNode = "", fromPin = ""] = from.split(".");
      const [toNode = "", toPin = ""] = to.split(".");
      return {
        id: `e${String(i)}`,
        from: { node: fromNode, pin: fromPin },
        to: { node: toNode, pin: toPin },
      };
    }),
  });
}

const families = (g: Graph): string[] =>
  validateGraph(g, catalog)
    .filter((issue) => issue.code === "mixed-families")
    .map((issue) => `${issue.severity} ${issue.nodeId ?? ""}: ${issue.message}`);

describe("network families", () => {
  it("accepts a Solana transfer on a Solana script", () => {
    const g = graph(
      [["t", "transfer", { literals: { from: SOL_WALLET, to: SOL_ADDRESS } }]],
      ["start.exec>t.exec"],
      "solana-devnet",
    );
    expect(families(g)).toEqual([]);
  });

  it("names both sides when one block mixes families", () => {
    const g = graph(
      [["t", "transfer", { literals: { from: EVM_WALLET, to: SOL_ADDRESS } }]],
      ["start.exec>t.exec"],
    );
    expect(families(g)).toEqual([
      "error t: Transfer › To is a Solana address, but Transfer › From is an EVM wallet. A block works on one network family.",
    ]);
  });

  it("follows family-bound wires to other blocks", () => {
    const g = graph(
      [
        ["b", "balance", { literals: { wallet: SOL_WALLET, chain: chainRef("solana-devnet") } }],
        ["t", "transfer", { literals: { from: EVM_WALLET, to: EVM_ADDRESS } }],
        ["c", "chain", { config: { chain: "base-sepolia" } }],
      ],
      ["start.exec>t.exec", "c.chain>t.chain", "c.chain>b.chain"],
    );
    const [message] = families(g);
    expect(message).toMatch(/is connected to a block where/);
    expect(message).toMatch(/Blocks wired together work on one network family\./);
  });

  it("does not join blocks through numbers, so a script may use both families", () => {
    const g = graph(
      [
        ["b", "balance", { literals: { wallet: SOL_WALLET, chain: chainRef("solana-devnet") } }],
        ["n", "number"],
        ["t", "transfer", { literals: { from: EVM_WALLET, to: EVM_ADDRESS } }],
      ],
      ["start.exec>t.exec", "b.count>n.n"],
    );
    expect(families(g)).toEqual([]);
  });

  it("uses the script's default network for an unset Network input", () => {
    const g = graph(
      [["t", "transfer", { literals: { from: SOL_WALLET, to: SOL_ADDRESS } }]],
      ["start.exec>t.exec"],
      "base-sepolia",
    );
    expect(families(g)).toEqual([
      "error t: Transfer › From is a Solana wallet, but the script's default network, Base Sepolia, is EVM. Set this block's Network to a matching network, or change the script's default network.",
    ]);
  });

  it("lets a block's own Network override the default", () => {
    const g = graph(
      [
        [
          "t",
          "transfer",
          { literals: { from: SOL_WALLET, to: SOL_ADDRESS, chain: chainRef("solana-fork") } },
        ],
      ],
      ["start.exec>t.exec"],
    );
    expect(families(g)).toEqual([]);
  });

  it("reads a family from a block's settings", () => {
    const g = graph(
      [
        ["c", "chain", { config: { chain: "solana-devnet" } }],
        ["t", "transfer", { literals: { from: EVM_WALLET, to: EVM_ADDRESS } }],
      ],
      ["start.exec>t.exec", "c.chain>t.chain"],
    );
    expect(families(g)[0]).toMatch(/Chain › Network is Solana/);
  });

  it("only warns about blocks that never run", () => {
    const g = graph([["t", "transfer", { literals: { from: EVM_WALLET, to: SOL_ADDRESS } }]]);
    expect(families(g)[0]).toMatch(/^warning t:/);
  });
});
