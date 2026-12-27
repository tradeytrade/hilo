import {
  GraphSchema,
  STABLECOINS,
  chainRef,
  encodeValue,
  moveToChain,
  nativeToken,
  parseAmount,
  validateGraph,
  type ChainKey,
  type Graph,
  type GraphInput,
  type TokenRef,
} from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { nodeRegistry } from "./registry";
import { TEMPLATES } from "./templates/templates";

const OTHER = "0x1212121212121212121212121212121212121212";
const BASE = "anvil-base-fork";
const literal = (value: Parameters<typeof encodeValue>[0]) =>
  z.json().parse(encodeValue(value).value);
const token = (value: TokenRef) => literal({ type: "token", value });
const amount = (text: string, of: TokenRef) =>
  literal({ type: "amount", value: parseAmount(text, of) });
const other: TokenRef = {
  family: "evm",
  chainId: 31337,
  address: OTHER,
  symbol: "OTHER",
  decimals: 18,
};
const usdc = STABLECOINS[BASE] ?? other;

type Block = Partial<GraphInput["nodes"][number]> & { readonly id: string; readonly type: string };

function script(nodes: readonly Block[], edges: GraphInput["edges"] = []): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "s",
    name: "s",
    settings: { chainDefault: BASE },
    nodes: nodes.map((node) => ({ position: { x: 0, y: 0 }, ...node })),
    edges,
  });
}

const move = (graph: Graph, to: ChainKey): Graph => moveToChain(graph, nodeRegistry, to);
const at = (graph: Graph, id: string) => graph.nodes.find((node) => node.id === id);
const problems = (graph: Graph): string[] =>
  validateGraph(graph, nodeRegistry)
    .filter(({ code }) => code === "other-network")
    .map(({ message }) => message);

describe("moveToChain", () => {
  it("takes Chain blocks, native coins and the stablecoin along, numbers unchanged", () => {
    const moved = move(
      script([
        { id: "chain", type: "data.chain", config: { chain: BASE } },
        {
          id: "send",
          type: "action.transfer",
          literals: {
            amount: amount("0.5", nativeToken(BASE)),
            chain: literal({ type: "chain", value: chainRef(BASE) }),
          },
        },
        { id: "usdc", type: "data.token", config: { address: usdc.address } },
        {
          id: "five",
          type: "data.amount",
          config: { value: "5" },
          literals: { token: token(usdc) },
        },
        { id: "send2", type: "action.transfer", literals: { amount: amount("2.5", usdc) } },
      ]),
      "anvil-bnb-fork",
    );
    const usdt = STABLECOINS["anvil-bnb-fork"];
    expect(usdt).toMatchObject({ symbol: "USDT", decimals: 18 });
    expect(moved.settings.chainDefault).toBe("anvil-bnb-fork");
    expect(at(moved, "chain")?.config.chain).toBe("anvil-bnb-fork");
    expect(at(moved, "send")?.literals).toEqual({
      amount: amount("0.5", nativeToken("anvil-bnb-fork")),
      chain: literal({ type: "chain", value: chainRef("anvil-bnb-fork") }),
    });
    expect(at(moved, "usdc")?.config.address).toBe(usdt?.address);
    expect(at(moved, "five")?.literals.token).toEqual(token(usdt ?? usdc));
    // 2.5 stays 2.5 although the decimals went from 6 to 18.
    expect(at(moved, "send2")?.literals.amount).toEqual(amount("2.5", usdt ?? usdc));
    expect(problems(moved)).toEqual([]);
  });

  it("cuts digits the new token cannot hold", () => {
    const graph = move(
      script([{ id: "a", type: "action.transfer", literals: { amount: amount("1", usdc) } }]),
      "anvil-bnb-fork",
    );
    const usdt = STABLECOINS["anvil-bnb-fork"] ?? usdc;
    const long = {
      ...graph,
      nodes: graph.nodes.map((node) => ({
        ...node,
        literals: { amount: amount("1.123456789", usdt) },
      })),
    };
    expect(at(move(long, BASE), "a")?.literals.amount).toEqual(amount("1.123456", usdc));
  });

  it("asks for the new address of any other token, and forgets it when the script moves back", () => {
    const before = script([
      { id: "go", type: "trigger.onRun" },
      { id: "token", type: "data.token", config: { address: OTHER } },
      { id: "list", type: "list.tokens", config: { addresses: ["native", OTHER] } },
      {
        id: "spend",
        type: "data.amount",
        config: { value: "1" },
        literals: { token: token(other) },
      },
    ]);
    const moved = move(before, "anvil-arbitrum-fork");
    expect(problems(moved)).toEqual([
      "Token: this token is on Base. Paste its address on Arbitrum.",
      "Token List: this token is on Base. Paste its address on Arbitrum.",
      "Amount: OTHER here is on Base, but the script runs on Arbitrum. Choose a token on Arbitrum.",
    ]);
    // Through a third network it still knows where the address came from.
    const further = move(moved, "anvil-polygon-fork");
    expect(problems(further)[0]).toContain("is on Base. Paste its address on Polygon.");
    expect(move(further, BASE)).toEqual(before);
  });

  it("leaves what was set to a different network on purpose", () => {
    const graph = script(
      [
        { id: "op", type: "data.chain", config: { chain: "anvil-optimism-fork" } },
        { id: "token", type: "data.token", config: { address: OTHER } },
      ],
      [{ id: "e", from: { node: "op", pin: "chain" }, to: { node: "token", pin: "chain" } }],
    );
    const moved = move(graph, "anvil-arbitrum-fork");
    expect(moved.nodes).toEqual(graph.nodes);
    expect(problems(moved)).toEqual([]);
  });

  it("changes version within a network without asking for anything", () => {
    const graph = script([
      { id: "token", type: "data.token", config: { address: OTHER } },
      { id: "usdc", type: "data.token", config: { address: usdc.address } },
    ]);
    const moved = move(graph, "base-sepolia");
    expect(at(moved, "token")).toBe(graph.nodes[0]);
    expect(at(moved, "usdc")?.config.address).toBe(STABLECOINS["base-sepolia"]?.address);
    expect(problems(moved)).toEqual([]);
  });

  it("moves every EVM template to every other EVM network without a problem", () => {
    const main = { id: "w1", address: OTHER, label: "Main" } as const;
    for (const template of TEMPLATES.filter(({ family }) => family === "evm")) {
      const graph = template.build({ main, savings: main }, "s", "base");
      for (const network of ["arbitrum", "optimism", "polygon", "bnb"] as const) {
        const to = `anvil-${network}-fork` as const;
        const moved = move(graph, to);
        expect(problems(moved)).toEqual([]);
        expect(JSON.stringify(moved)).not.toContain("31337");
        expect(move(moved, BASE)).toEqual(graph);
      }
    }
  });
});
